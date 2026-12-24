/** Durable Session-message acceptance checks for teammate provisioning. */

import { z } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

/** Host-only facts needed to admit a child, excluding messages inherited by a fork. */
const admissionSchema = z.object({
  inherited: z.int().nonnegative(),
  providerChild: z.boolean(),
  first: z.string().optional(),
  'next-turn': z.array(z.string()),
  'next-step': z.array(z.string()),
}).strict()

/** Suffix facts used while confirming one member's initial prompt. */
export type Admission = z.infer<typeof admissionSchema>

/** A child descriptor reserves its identity even when a reader cannot decode the provider. */
export const admissionDefinition: ProjectionDefinition<'teamAdmission', Admission> = {
  key: 'teamAdmission',
  stateVersion: 1,
  stateSchema: admissionSchema,
  init: (_header, inherited) => ({ inherited, providerChild: false, 'next-turn': [], 'next-step': [] }),
  apply(state, event) {
    if (event.seq < state.inherited) return state
    if (event.type === 'subagent/descriptor' && !state.providerChild) return { ...state, providerChild: true }
    if (state.first !== undefined) return state
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      return { ...state, first: event.data.id, 'next-turn': [], 'next-step': [] }
    }
    if (event.type !== 'agent/inbox/spliced') return state
    const { target, start, removedCount, inserted } = event.data
    const pending = state[target].toSpliced(start, removedCount ?? 0, ...inserted.map(item => item.id))
    return { ...state, [target]: pending }
  },
}

type InboxProjection = Record<'next-turn' | 'next-step', UserMessage[]>

/** Fold the durable inbox suffix into the messages still awaiting a claim. */
function pendingInboxMessages(events: readonly SessionEvent[]): UserMessage[] {
  const inbox: InboxProjection = { 'next-turn': [], 'next-step': [] }
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const pending = inbox[event.data.target]
    pending.splice(event.data.start, event.data.removedCount ?? 0, ...event.data.inserted)
  }
  return [...inbox['next-turn'], ...inbox['next-step']]
}

/**
 * Test whether one message is model-visible or still durably pending.
 * @param events - one Session's non-inherited event suffix.
 * @param predicate - identity check for the accepted message.
 * @returns whether history or the current inbox contains a match.
 */
export function messageAccepted(
  events: readonly SessionEvent[],
  predicate: (message: UserMessage) => boolean,
): boolean {
  return events.some(event => event.type === 'user/message' && predicate(event.data))
    || pendingInboxMessages(events).some(predicate)
}
