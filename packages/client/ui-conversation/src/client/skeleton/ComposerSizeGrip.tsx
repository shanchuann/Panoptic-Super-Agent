/** Resize the PCS prompt card around its bottom-right corner. */
import { useRef, type RefObject } from 'react'
import css from './InputBar.module.css'

/** @param props - composer card reference and accessible grip label.
 * @returns the pointer and keyboard resize control.
 */
export function ComposerSizeGrip({ card, label }: { card: RefObject<HTMLDivElement | null>; label: string }) {
  const start = useRef<{ x: number; y: number; width: number; textHeight: number } | undefined>(undefined)
  const measure = () => {
    const element = card.current
    if (element === null) return undefined
    return { width: element.offsetWidth, textHeight: element.querySelector<HTMLElement>(`.${css.scroll}`)?.offsetHeight ?? 52 }
  }
  const resize = (width: number, textHeight: number): void => {
    card.current?.style.setProperty('--pcs-prompt-width', `${Math.max(320, width)}px`)
    card.current?.style.setProperty('--pcs-prompt-text-height', `${Math.max(52, Math.min(320, textHeight))}px`)
  }
  return <button type="button" className={css.sizeGrip} data-pcs-composer-resize aria-label={label} title={label}
    onPointerDown={(event) => {
      if (event.button !== 0) return
      const current = measure()
      if (current === undefined) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = { x: event.clientX, y: event.clientY, ...current }
    }}
    onPointerMove={(event) => {
      const initial = start.current
      if (initial === undefined || !event.currentTarget.hasPointerCapture(event.pointerId)) return
      resize(initial.width + initial.x - event.clientX, initial.textHeight + initial.y - event.clientY)
    }}
    onLostPointerCapture={() => { start.current = undefined }}
    onPointerCancel={() => { start.current = undefined }}
    onKeyDown={(event) => {
      const current = measure()
      if (current === undefined) return
      const dx = event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0
      const dy = event.key === 'ArrowUp' ? 12 : event.key === 'ArrowDown' ? -12 : 0
      if (dx === 0 && dy === 0) return
      event.preventDefault()
      resize(current.width + dx, current.textHeight + dy)
    }}
  />
}
