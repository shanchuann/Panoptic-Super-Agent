import { createUserMessage, createAssistantMessage } from '@deepseek-ai/dsh-llm'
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

it('replays owner and assistant text into chat without publishing reasoning', () => {
  const lead = SessionId('lead')
  const definition = teamWorkbenchDefinition(() => brandString<WorkspaceId>('workspace'))
  const initial = definition.init({ version: SESSION_FORMAT_VERSION, id: lead, createdAt: 0, isSeeded: false }, SessionLogOffset(0))
  const prompt = definition.apply(initial, { type: 'user/message', surfaceOp: 'append', seq: SessionSeq(1), time: 10,
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Review' }] }) })
  const answer = definition.apply(definition.stateSchema.parse(prompt), {
    type: 'assistant/message', surfaceOp: 'append', seq: SessionSeq(2), time: 12, data: {
      stream: [], turn: 1, step: 1,
      message: createAssistantMessage({ source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
        content: [{ type: 'reasoning', text: 'private' }, { type: 'text', text: 'Ready' }] }),
    },
  })
  const notice: SessionEvent<'user/message'> = { type: 'user/message', surfaceOp: 'append', seq: SessionSeq(4), time: 14,
    data: createUserMessage({
      source: { kind: 'subagent-settled', form: 'notice', summary: 'Done', senderSessionId: SessionId('writer') },
      content: [{ type: 'text', text: 'Done' }, { type: 'text', text: 'Its closing message:' }, { type: 'text', text: 'Draft' }],
    }) }
  expect(definition.apply(answer, notice)).toBe(answer)
  const roster = definition.apply(answer, { type: 'team/member', seq: SessionSeq(3), time: 13,
    data: { version: 2, teamId: TeamId(lead), member: { id: SessionId('writer'), name: 'writer', phase: 'active',
      description: 'Draft', provider: 'spawn', context: 'fresh' } } })
  const member = definition.apply(definition.stateSchema.parse(roster), notice)
  expect(definition.wire?.view(member).events).toMatchObject([
    { title: 'project-owner', summary: 'Review' }, { title: 'assistant', summary: 'Ready' },
    { kind: 'member', title: 'writer' }, { senderId: 'writer', summary: 'Draft' },
  ])
})
