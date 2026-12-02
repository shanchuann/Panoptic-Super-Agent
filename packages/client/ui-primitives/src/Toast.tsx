import { Fragment, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconCheckCircleOutlineRegular } from './icons/index.tsx'
import { PcsToastContext } from './PcsToastProvider.tsx'
import css from './Toast.module.css'

/** Full-opacity hold before the fade starts, when the owner names none. */
const HOLD_MS = 3000
/** Fade duration. Must agree with the stylesheet's toast-fade duration. */
const FADE_MS = 1000

/**
 * Transient top-center banner: slides in, holds at full opacity, fades out,
 * then reports done so the owner can unmount it. Re-showing the same text
 * restarts the cycle when the owner remounts the component (key it by a
 * per-show sequence). Rendered through a body portal so an owner inside a
 * transformed or filtered ancestor cannot trap the fixed banner in that
 * ancestor's box.
 * With unchanged holdMs, parent rerenders do not extend the lifetime.
 * Completion calls the latest onDone handler; fully faded actions receive no input.
 *
 * The hold is the owner's to set, because how long a banner has to stay
 * depends on how much there is to read: a one-line limit lands in the default
 * window, while a failure that names what broke does not. One value drives
 * both the unmount timer and the stylesheet's fade delay — the stylesheet
 * reads it as a custom property — so the two can no longer disagree and leave
 * the banner unmounting mid-fade.
 * @param props.text - resolved banner copy; the owner passes localized text.
 * @param props.icon - optional leading glyph (e.g. a warning icon); ignored
 * under `tone="success"`, which brings its own glyph.
 * @param props.tone - Status for the PCS stack. Success takes the green check
 * in the standalone banner.
 * @param props.actions - optional inline actions continuing the sentence:
 * each renders its plain-text `prefix` (a connective like 或) followed by its
 * localized `label` as blue clickable text, flowing after `text` as one
 * sentence. Each press is the owner's to handle (e.g. undo the reported
 * change, then unmount the toast). The PCS stack expands under the pointer.
 * Individual banners receive pointer input only on their actions.
 * @param props.holdMs - Time before dismissal. Defaults to 3000. Zero stays open in the PCS stack.
 * @param props.dismissible - Whether the PCS stack can close or swipe this notification away.
 * @param props.anchor - optional element whose center an individual banner follows.
 * The PCS stack uses the viewport center.
 * @param props.onDone - called once the fade completes; unmount the toast here.
 * @returns the floating banner.
 */
export function Toast(props: ToastProps) {
  const stack = useContext(PcsToastContext)
  const id = useId()
  const { text, icon, tone, holdMs = HOLD_MS, actions, dismissible, onDone } = props
  const latestOnDone = useRef(onDone)
  useLayoutEffect(() => { latestOnDone.current = onDone }, [onDone])
  useLayoutEffect(() => () => { stack?.remove(id) }, [stack, id])
  useLayoutEffect(() => {
    stack?.publish(id, {
      title: text,
      status: tone ?? (icon === undefined ? 'neutral' : 'info'),
      icon: tone === undefined ? icon : undefined,
      duration: holdMs,
      dismissible,
      actions: actions?.map(action => ({ label: `${action.prefix ?? ''}${action.label}`, onClick: action.onClick })),
    }, () => { latestOnDone.current() })
  }, [stack, id, text, icon, tone, holdMs, actions, dismissible])
  return stack === null ? <LegacyToast {...props} /> : null
}

interface ToastProps {
  text: string
  icon?: ReactNode
  tone?: 'success' | 'error' | 'loading' | 'info'
  anchor?: HTMLElement | null
  holdMs?: number
  dismissible?: boolean
  actions?: readonly { label: string; prefix?: string; onClick: () => void }[]
  onDone: () => void
}

function LegacyToast({ text, icon, tone, anchor, holdMs = HOLD_MS, actions, onDone }: ToastProps) {
  const latestOnDone = useRef(onDone)
  useLayoutEffect(() => { latestOnDone.current = onDone }, [onDone])
  useEffect(() => {
    const timer = setTimeout(() => { latestOnDone.current() }, holdMs + FADE_MS)
    return () => { clearTimeout(timer) }
  }, [holdMs])
  // Anchor-centered placement re-measures on window resizes; the banner lives
  // four seconds, so sub-window layout drift within that span stays out of
  // scope.
  const [left, setLeft] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (anchor == null) return
    const measure = (): void => {
      const rect = anchor.getBoundingClientRect()
      setLeft(rect.left + rect.width / 2)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('resize', measure) }
  }, [anchor])
  return createPortal(
    <div
      className={css.toast}
      role="alert"
      style={{
        ...left === null ? {} : { left },
        '--dsh-toast-hold': `${String(holdMs)}ms`,
      } as CSSProperties}
    >
      {tone === 'success'
        ? <span className={`${css.icon} ${css.success}`} aria-hidden><IconCheckCircleOutlineRegular /></span>
        : icon !== undefined && <span className={css.icon} aria-hidden>{icon}</span>}
      <span className={css.text}>
        {text}
        {actions?.map(action => (
          <Fragment key={action.label}>
            {action.prefix}
            <button type="button" className={css.action} onClick={action.onClick}>
              {action.label}
            </button>
          </Fragment>
        ))}
      </span>
    </div>,
    document.body,
  )
}
