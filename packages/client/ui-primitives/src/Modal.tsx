import { useRef } from 'react'
import type { KeyboardEventHandler, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { Alert, AlertClose, AlertContent, AlertDescription, AlertIcon, AlertTitle } from './beui/components/motion/alert.tsx'
import { IconCloseOutlineRegular, IconWarningOutlineRegular } from './icons/index.tsx'
import { useModalLayer } from './useModalLayer.ts'
import css from './Modal.module.css'

interface ModalBaseProps {
  open: boolean
  onClose: () => void
  title: string
  titleId?: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
  contentClassName?: string
  shortcutModal?: string
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
  backdropBlur?: boolean
  backdropDim?: boolean
  tone?: 'alert'
}

type ModalProps = ModalBaseProps & (
  | { headless: true; closeLabel?: never }
  | { headless?: false; closeLabel: string }
)

/**
 * Render a centered, body-portaled modal over a blurred page mask.
 * @param props.open - whether the dialog is showing.
 * @param props.onClose - application close command, Escape, or mask click; while a menu is open inside the
 * dialog, Escape belongs to that menu first.
 * @param props.title - dialog heading (aria-label in every mode).
 * @param props.titleId - optional heading ID for content that references the visible title.
 * @param props.closeLabel - localized accessible close-button label.
 * @param props.description - optional supporting sentence under the title.
 * @param props.children - dialog body; mark its initial-focus control with
 * data-modal-autofocus instead of React autoFocus to preserve return focus.
 * @param props.footer - action row (Cancel / Create).
 * @param props.contentClassName - optional class for a scrollable content region.
 * @param props.backdropBlur - disable when the caller already blurs the page; defaults to true.
 * @param props.backdropDim - disable to reuse a parent dialog's dimming; defaults to true.
 * @param props.tone - alert treatment for actionable diagnostic dialogs.
 * @param props.shortcutModal - command scope allowed by shortcut owners; unnamed
 * dialogs block application commands unless their owner allows the "other" scope.
 * @param props.headless - render children directly in the card (no default
 * header/close/body chrome); mask, card, Escape, and aria-label remain.
 * @param props.onKeyDownCapture - handle a nested dialog's keys before the document Escape listeners.
 * @returns null when closed; otherwise the overlay tree.
 */
export function Modal({
  open, onClose, title, titleId, closeLabel, description, children, footer, className, contentClassName,
  onKeyDownCapture, headless = false, backdropBlur = true, backdropDim = true, shortcutModal, tone,
}: ModalProps) {
  const dialog = useRef<HTMLDivElement>(null)
  useModalLayer(dialog, open, onClose)

  if (!open) return null
  const pcsAlert = tone === 'alert' && (globalThis as { __PANOPTIC_PROJECT_HOME__?: boolean }).__PANOPTIC_PROJECT_HOME__ === true

  return createPortal((
    <div className={css.root} role="presentation" onKeyDownCapture={onKeyDownCapture}>
      <div className={css.mask} data-transparent={!backdropDim || undefined}
        style={backdropBlur ? undefined : { backdropFilter: 'none' }} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialog}
        tabIndex={-1}
        data-shortcut-modal={shortcutModal}
        className={clsx(css.dialog, tone === 'alert' && css.alert, className)}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {headless ? children
          : pcsAlert ? <>
            <Alert className={css.alertCard} variant="destructive" open onOpenChange={onClose}
              {...closeLabel === undefined ? {} : { labels: { dismiss: closeLabel } }}>
              <AlertIcon />
              <AlertContent className={contentClassName}>
                <AlertTitle><h2 id={titleId} className={css.title}>{title}</h2></AlertTitle>
                {description && <AlertDescription>{description}</AlertDescription>}
                {children !== undefined && <div className={css.alertBody}>{children}</div>}
              </AlertContent>
              <AlertClose />
            </Alert>
            {footer !== undefined && <div className={css.footer}>{footer}</div>}
          </>
            : (
              <>
                <div className={clsx(css.content, contentClassName)}>
                  <div className={css.header}>
                    <h2 id={titleId} className={css.title}>
                      {tone === 'alert' && <span className={css.alertIcon} aria-hidden="true"><IconWarningOutlineRegular size={17} /></span>}
                      {title}
                    </h2>
                    <button type="button" className={css.close} aria-label={closeLabel} onClick={onClose}>
                      <IconCloseOutlineRegular size={14} />
                    </button>
                  </div>
                  {description !== undefined && description !== '' && (
                    <p className={css.description}>{description}</p>
                  )}
                  {children !== undefined && <div className={css.body}>{children}</div>}
                </div>
                {footer !== undefined && <div className={css.footer}>{footer}</div>}
              </>
            )}
      </div>
    </div>
  ), document.body)
}
