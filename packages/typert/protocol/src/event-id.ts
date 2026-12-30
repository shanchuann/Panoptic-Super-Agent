/** Client-side correlation for a pending Host waterfall across connection generations. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Host event identity. It does not grant permission or acknowledge a reply. */
export type RemoteEventId = Branded<'RemoteEventId'>

/** Non-enumerable Client request metadata shared across independently bundled listeners. */
export const TYPERT_REMOTE_EVENT_ID = Symbol.for('dsh.typert.remote-event-id')

/**
 * Read the Host identity of a forwarded waterfall without extending the event's payload type.
 * @param request - Client request received from a scoped listener.
 * @returns The pending event's identity, absent on locally dispatched requests.
 */
export function remoteEventIdOf(request: object): RemoteEventId | undefined {
  return (request as { readonly [TYPERT_REMOTE_EVENT_ID]?: RemoteEventId })[TYPERT_REMOTE_EVENT_ID]
}
