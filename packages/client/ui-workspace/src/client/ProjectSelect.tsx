/** One labelled beUI picker for project filters and submitted fields. */
import { useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './ProjectSelect.module.css'

/**
 * @param props - Current selection or initial form value and available labels.
 * @returns A searchable-by-typing listbox and, for forms, one successful control.
 */
export function ProjectSelect({ name, label, options, value, initial, onChange }: {
  name?: string
  label: string
  options: readonly { value: string; label: string }[]
  value?: string
  initial?: string
  onChange?: (value: string) => void
}) {
  const [local, setLocal] = useState(initial)
  const selected = options.find(item => item.value === (value ?? local))?.value ?? options[0]?.value ?? ''
  return <div className={css.field}>
    <span>{label}</span>
    <Select value={selected} onValueChange={(next) => { setLocal(next); onChange?.(next) }}
      disabled={!options.length} className={css.picker ?? ''}>
      <SelectTrigger label={label}><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent label={label}>
        {options.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
      </SelectContent>
    </Select>
    {name !== undefined && <input type="hidden" name={name} value={selected} />}
  </div>
}
