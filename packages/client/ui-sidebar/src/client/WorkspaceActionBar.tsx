/** PCS port of beUI's Expandable Action Bar with the existing workspace actions. */
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { IconDarkOutlineMedium, IconLightOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspaceActionOptions } from './contract/slots.ts'
import css from './WorkspaceActionBar.module.css'

const swap = { type: 'spring', stiffness: 460, damping: 30, mass: .55 } as const
const layout = { type: 'spring', stiffness: 360, damping: 32, mass: .6 } as const

/**
 * Switch to the opposite scheme from the global workspace toolbar.
 * @param props - Resolved scheme, target label, and the persisted theme action.
 * @returns The sun or moon toolbar action.
 */
export function WorkspaceThemeAction({ scheme, onChange, label }: {
  scheme: 'light' | 'dark'
  onChange: (scheme: 'light' | 'dark') => void
  label: string
}) {
  const activeTransition = useRef<ViewTransition | undefined>(undefined)
  const next = scheme === 'dark' ? 'light' : 'dark'
  const Icon = next === 'light' ? IconLightOutlineMedium : IconDarkOutlineMedium
  const toggle = (): void => {
    if (typeof document.startViewTransition !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onChange(next)
      return
    }
    activeTransition.current?.skipTransition()
    document.documentElement.dataset.pcsThemeBlinds = ''
    const transition = document.startViewTransition(() => { onChange(next) })
    activeTransition.current = transition
    const clear = (): void => {
      if (activeTransition.current !== transition) return
      activeTransition.current = undefined
      delete document.documentElement.dataset.pcsThemeBlinds
    }
    void transition.finished.then(clear, clear)
  }
  return <WorkspaceAction id="appearance" label={label} icon={<Icon size={16} />} onClick={toggle} />
}

const Bar = createContext<{
  expanded: boolean
  highlighted: string | null
  highlight: (id: string) => void
} | null>(null)

/** @param props - localized navigation label, selected panel and launcher elements.
 * @returns the expandable workspace action track.
 */
export function WorkspaceActionBar({ label, active, children }: { label: string; active: string | null; children: ReactNode }) {
  const groupId = useId()
  const track = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const pointerInside = useRef(false)
  const collapseTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => { window.clearTimeout(collapseTimer.current) }, [])
  const open = (): void => {
    window.clearTimeout(collapseTimer.current)
    setExpanded(true)
  }
  const close = (): void => {
    window.clearTimeout(collapseTimer.current)
    const settle = (): void => {
      if (document.documentElement.hasAttribute('data-pcs-theme-blinds') || track.current?.querySelector('[aria-expanded="true"]')) {
        collapseTimer.current = window.setTimeout(settle, 120)
        return
      }
      if (track.current?.matches(':hover, :has(:focus-visible)')) return
      setExpanded(false)
      setHovered(null)
    }
    collapseTimer.current = window.setTimeout(settle, 160)
  }
  return (
    <LayoutGroup id={groupId}>
      <Bar.Provider value={{ expanded, highlighted: hovered ?? active, highlight: setHovered }}>
        <nav ref={track} className={css.track} data-pcs-action-bar data-expanded={expanded}
          aria-label={label}
          onPointerEnter={(event) => {
            if (event.pointerType === 'touch') return
            pointerInside.current = true
            open()
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'touch') return
            pointerInside.current = false
            setHovered(null)
            if (!event.currentTarget.matches(':has(:focus-visible)')) close()
          }}
          onFocus={(event) => { if (event.target.matches(':focus-visible')) open() }}
          onBlur={(event) => { if (!pointerInside.current && !event.currentTarget.contains(event.relatedTarget)) close() }}>
          {children}
        </nav>
      </Bar.Provider>
    </LayoutGroup>
  )
}

/** @param props - icon, localized label and action for one workspace control.
 * @returns a keyboard-accessible action with a shared moving highlight.
 */
export function WorkspaceAction({ id, label, icon, onClick, ...attributes }: WorkspaceActionOptions & { id: string }) {
  const bar = useContext(Bar)
  const reduced = useReducedMotion()
  const expanded = bar?.expanded === true
  const highlighted = bar?.highlighted === id
  return (
    <motion.button {...attributes} type="button" className={css.item} aria-label={label}
      data-highlighted={highlighted || undefined} onClick={onClick}
      transition={swap}
      {...reduced ? {} : { whileTap: { scale: .96 } }}
      onPointerEnter={(event) => { if (event.pointerType !== 'touch') bar?.highlight(id) }}>
      {highlighted && <motion.span {...reduced ? {} : { layoutId: 'action-bar-highlight' }} className={css.highlight} transition={swap} />}
      <span className={css.icon} aria-hidden="true">{icon}</span>
      <motion.span aria-hidden="true" className={css.label} initial={false}
        animate={{ width: expanded ? 'auto' : 0, marginLeft: expanded ? 8 : 0,
          opacity: expanded ? 1 : 0, x: expanded || reduced ? 0 : -4, filter: expanded || reduced ? 'blur(0px)' : 'blur(3px)' }}
        transition={reduced ? { duration: 0 } : layout}>{label}</motion.span>
    </motion.button>
  )
}
