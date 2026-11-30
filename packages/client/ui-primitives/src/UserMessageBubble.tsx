/** Shared user-message background, typography, and content inset. */
import type { ComponentPropsWithoutRef } from 'react'
import clsx from 'clsx'
import { MessageBubble, MessageBubbleContent } from './beui/components/agents/message-bubble.tsx'
import { usesBeUi } from './beui/profile.ts'
import css from './UserMessageBubble.module.css'

/** Native div attributes for user-authored message content. */
export type UserMessageBubbleProps = ComponentPropsWithoutRef<'div'>

/**
 * Render user-style message content without row placement or actions.
 * @param props - Native div attributes and the caller-owned content.
 * @returns A theme-aware message surface that wraps its content.
 */
export function UserMessageBubble({ className, ...props }: UserMessageBubbleProps) {
  if (usesBeUi()) return (
    <MessageBubble align="end" variant="tint" animateIn>
      <MessageBubbleContent {...props} className={clsx(css.registry, className)} />
    </MessageBubble>
  )
  return <div {...props} className={clsx(css.bubble, className)} />
}
