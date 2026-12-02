// Input: single-line text input atom (search boxes, inline forms). Multi-line
// inline edits use InlineEditor; the composer is owned by the conversation package.

import { forwardRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react'
import clsx from 'clsx'
import { Input as BeUiInput } from './beui/components/motion/input.tsx'
import { usesBeUi } from './beui/profile.ts'
import css from './Input.module.css'

/**
 * Render a text input with an optional leading icon.
 * @param props.icon - optional 16px leading icon node.
 * @param ref - the native input, cleared when it unmounts.
 * @returns wrapper span containing the native input; input attributes pass through.
 */
export const Input = forwardRef<HTMLInputElement, {
  icon?: ReactNode
  className?: string
} & InputHTMLAttributes<HTMLInputElement>>(function Input({ icon, className, ...rest }, ref) {
  if (usesBeUi()) {
    const { onChange, ...attributes } = rest
    return <BeUiInput ref={ref} nativeValue className={className ?? ''}
      classNames={{ field: css.registryField ?? '', input: css.registryInput ?? '' }}
      leftIcon={icon} error={rest['aria-invalid'] === true || rest['aria-invalid'] === 'true'}
      {...onChange === undefined ? {} : { onInputChange: onChange }} {...attributes} />
  }
  return (
    <span className={clsx(css.wrap, className)}>
      {icon != null && <span className={css.icon}>{icon}</span>}
      <input ref={ref} className={css.input} {...rest} />
    </span>
  )
})

/**
 * Render a multi-line form field with the same focus and validation treatment as Input.
 * @param props - native textarea attributes and optional wrapper class.
 * @param ref - the native textarea.
 * @returns the form field.
 */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return (
      <span className={clsx(css.wrap, css.multiline, className)}>
        <textarea className={css.input} ref={ref} {...rest} />
      </span>
    )
  },
)
