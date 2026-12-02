/** The PCS shell owns one beUI notification stack for its mounted features. */
import { createContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { AnimatedToastStack, useAnimatedToastStack, type ToastInput } from './beui/components/motion/animated-toast-stack.tsx'
import css from './Toast.module.css'

interface PcsToastPublisher {
  publish: (id: string, input: ToastInput, done: () => void) => void
  remove: (id: string) => void
}

/** A notification stack scoped to the current React shell. */
export const PcsToastContext = createContext<PcsToastPublisher | null>(null)

/**
 * Own the notification viewport and report dismissal to registered callers.
 * @param props - The workspace tree that may show notifications.
 * @returns The workspace and its top-center notification portal.
 */
export function PcsToastProvider({ children }: { children: ReactNode }) {
  const { toasts, showToast, updateToast, dismissToast, pause, resume } = useAnimatedToastStack()
  const owners = useRef(new Map<string, { duration: number | undefined; done: () => void }>())
  const visible = useRef(new Set<string>())
  const publisher = useMemo<PcsToastPublisher>(() => ({
    publish(id, input, done) {
      const owner = owners.current.get(id)
      owners.current.set(id, { duration: input.duration, done })
      if (owner === undefined) showToast({ ...input, id })
      else {
        const { duration, ...content } = input
        updateToast(id, duration === owner.duration ? content : input)
      }
    },
    remove(id) {
      owners.current.delete(id)
      dismissToast(id)
    },
  }), [dismissToast, showToast, updateToast])

  useEffect(() => {
    const current = new Set(toasts.map(toast => toast.id))
    for (const id of visible.current) {
      if (current.has(id)) continue
      const owner = owners.current.get(id)
      owners.current.delete(id)
      owner?.done()
    }
    visible.current = current
  }, [toasts])

  return <PcsToastContext.Provider value={publisher}>
    {children}
    <AnimatedToastStack toasts={toasts} onDismiss={dismissToast} onPause={pause} onResume={resume}
      position="bottom-right" placement="fixed" className={css.pcsToastRoot}
      portalRoot={document.querySelector('[data-pcs-toast-stack]')} />
  </PcsToastContext.Provider>
}
