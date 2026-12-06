import { expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { TeamId, TeamMessageId } from '../src/types.ts'
import { teamTimelineContent } from '../src/workbench-message.ts'
import { teamWorkbenchDefinition } from '../src/workbench-projection.ts'

it('retains full two-KiB text and marks larger UTF-8 text without splitting a character', () => {
  const exact = [{ type: 'text' as const, text: 'x'.repeat(2048) }]
  expect(teamTimelineContent(exact)).toEqual(exact)
  const oversized = [{ type: 'text' as const, text: '🧪'.repeat(520) }]
  expect(teamTimelineContent(oversized)).toEqual([
    { type: 'text', text: '🧪'.repeat(500) },
    { type: 'team-message-truncation', truncated: true, storedChars: 500, originalBytes: 2080 },
  ])
  expect(oversized[0]?.text).toHaveLength(1040)
})

it('keeps the latest Lead events by sequence regardless of timestamps and hides non-project timelines', () => {
  const lead = SessionId('lead')
  const target = SessionId('member')
  const workspaceId = brandString<WorkspaceId>('workspace')
  const definition = teamWorkbenchDefinition(id => id === lead ? workspaceId : undefined)
  const initial = (id: typeof lead) => definition.init({
    version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false,
  }, SessionLogOffset(0))
  const records: SessionEvent<'team/message/queued'>[] = Array.from({ length: 201 }, (_, seq) => ({
    type: 'team/message/queued', seq: SessionSeq(seq), time: 1000 - seq,
    data: {
      version: 2, teamId: TeamId(lead), message: {
        id: TeamMessageId(String(seq)), senderId: lead, senderName: 'lead',
        targetId: target, content: [{ type: 'text', text: 'Note ' + String(seq) }],
      },
    },
  }))
  const state = records.reduce(definition.apply, initial(lead))
  const view = definition.wire?.view(state)
  expect(view).toMatchObject({ enabled: true, workspaceId })
  expect(view?.events).toHaveLength(200)
  expect(view?.events[0]).toMatchObject({ seq: 1, at: 999, summary: 'Note 1' })
  expect(view?.events.at(-1)).toMatchObject({ seq: 200, at: 800, targetId: target, messageId: '200' })
  expect(definition.wire?.view(records.reduce(definition.apply, initial(target)))).toEqual({ enabled: true, events: [] })
})
