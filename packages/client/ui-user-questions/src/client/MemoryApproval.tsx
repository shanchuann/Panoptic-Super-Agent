/** Present explicit project memory decisions through the shared approval card. */

import type {} from '@deepseek-ai/dsh-client-ui-approval/client'
import type { PendingQuestion, QuestionComposerProps } from './contract/slots.ts'

/**
 * @param pending - Interaction elected for the current Session.
 * @returns The memory owner's fixed decision, or null to keep the regular composer.
 */
export function memoryDecision(pending: PendingQuestion) {
  if (pending.kind !== 'question' || pending.questions.length !== 1) return null
  const item = pending.questions[0]
  if (!item || !/^memory-\d+$/.test(item.id) || item.intent?.kind !== 'approval' || !item.intent.display) return null
  return { pending, id: item.id, intent: item.intent, display: item.intent.display }
}

type Props = Pick<QuestionComposerProps, 'resolveText' | 'renderFactorySlot'> & {
  matched: NonNullable<ReturnType<typeof memoryDecision>>
}

/**
 * @param props - Scoped approval renderer and the active question's localized labels.
 * @returns A single decision with the original protocol values.
 */
export function MemoryApproval({ matched, resolveText, renderFactorySlot }: Props) {
  const { pending, id, intent, display } = matched
  const answer = (value: string) => pending.answer({ answers: [{ id, selected: [value] }] })
  return renderFactorySlot('conversation.approval.card', {
    requestKey: pending.key,
    title: resolveText(display.question),
    ...(display.detail && { description: resolveText(display.detail) }),
    ...(display.approve && { allowLabel: resolveText(display.approve) }),
    canAnswer: () => {
      const active = pending.snapshot()
      return !active.closed && active.channel !== 'none'
    },
    onAllow: () => answer(intent.approve),
    onReject: () => answer(intent.reject),
  })
}
