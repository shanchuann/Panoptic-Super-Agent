// Button: token-styled button atom. Variants map to the --dsw-alias-button-*
// fill families; no framework imports, all behavior via props.

import { forwardRef, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button as BeUiButton } from './beui/components/motion/button/base.tsx'
import { usesBeUi } from './beui/profile.ts'
import css from './Button.module.css'

/** Visual variant, each backed by its --dsw-alias-button-* token family. */
export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar'

type ButtonProps = {
  variant?: ButtonVariant
  size?: 'md' | 'sm'
  icon?: ReactNode
  className?: string | undefined
  children?: ReactNode
} & ButtonHTMLAttributes<HTMLButtonElement>

/**
 * Render a button.
 * @param props.variant - visual family (default 'ghost'); outlined buttons use a DPR-aware inset stroke.
 * @param props.size - 'md' 36px control with 12px corners or 'sm' 28px control with 8px corners.
 * @param props.icon - optional leading 16px icon node.
 * @param ref - native button for focus management and overlay anchors.
 * @returns the button element; native button attributes pass through.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = 'ghost', size = 'md', icon, className, children, ...rest
}, ref) {
  const content = <>{icon != null && <span className={css.icon}>{icon}</span>}{children}</>
  if (usesBeUi() && !rest.onDragStart && !rest.onDragEnd && !rest.onDrag && !rest.onAnimationStart) {
    const { onDragStart: _onDragStart, onDragEnd: _onDragEnd, onDrag: _onDrag,
      onAnimationStart: _onAnimationStart, style, ...attributes } = rest
    return (
      <BeUiButton ref={ref} variant={variant === 'toolbar' ? 'secondary' : variant} size={size}
        className={clsx(css.registry, className)}
        {...style === undefined ? {} : { style: style as NonNullable<ComponentProps<typeof BeUiButton>['style']> }}
        {...attributes}>{content}</BeUiButton>
    )
  }
  return (
    <button ref={ref} type="button" className={clsx(css.button, css[variant], css[size], className)} {...rest}>
      {content}
    </button>
  )
})
