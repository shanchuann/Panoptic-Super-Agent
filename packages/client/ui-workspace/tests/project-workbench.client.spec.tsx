// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { useState, type ComponentProps } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '../src/client/ProjectGraph.tsx'
import { ProjectWorkbench } from '../src/client/ProjectWorkbench.tsx'
import { emptyWorkbench, workbenchFeed, type WorkbenchEvent, type WorkbenchProjection } from '../src/client/project-workbench.ts'
import { graphEn } from '../src/client/project-graph-locales.ts'

const t = makeTranslate(graphEn)
const projectCards = new Map()
const useSessionStatus: Parameters<typeof ProjectWorkbench>[0]['useSessionStatus'] = selector => selector(new Map())
const session = 'member-session' as SessionId
const event = (id: string, recordedAt: number): WorkbenchEvent => ({ id, at: 1000 - recordedAt, recordedAt, kind: 'message', title: id })
const projection: WorkbenchProjection = {
  members: [{ id: 'reviewer', name: 'Reviewer', phase: 'idle', session }],
  tasks: [{ id: 'review', title: 'Review result', status: 'blocked', blockedBy: ['draft'], writeScopes: ['report.md'] }],
  teamEvents: [
    { ...event('Sent to reviewer', 3), to: 'reviewer', seq: 1, reference: { kind: 'session', session, seq: 23 } },
    { ...event('Older clock', 1), seq: 2, reference: { kind: 'unavailable' } },
  ],
  projectEvents: [{ ...event('Open review task', 2), kind: 'task', reference: { kind: 'task', id: 'review' } }],
}

function WorkbenchFixture(props: Omit<ComponentProps<typeof ProjectWorkbench>, 'view' | 'setView'>) {
  const [view, setView] = useState<ComponentProps<typeof ProjectWorkbench>['view']>('team')
  return <ProjectWorkbench {...props} view={view} setView={setView} />
}

afterEach(cleanup)

it('preserves append order through clock regressions, ties, duplicate records, and display timestamps', () => {
  const result = workbenchFeed({ ...projection,
    projectEvents: [event('same-time-b', 2), event('same-time-a', 2), event('Sent to reviewer', 3)],
  })
  expect(result.map(item => item.id)).toEqual(['same-time-a', 'same-time-b', 'Sent to reviewer', 'Older clock'])
})

it('keeps the newest 200 merged events', () => {
  const teamEvents = Array.from({ length: 201 }, (_, seq) => ({ ...event(String(seq), seq), seq }))
  const result = workbenchFeed({ ...emptyWorkbench, teamEvents })
  expect(result).toHaveLength(200)
  expect(result[0]?.id).toBe('1')
  expect(result.at(-1)?.id).toBe('200')
})

it('filters, locates records and restores keyboard focus after inspecting a task', async () => {
  const openSession = vi.fn()
  const openHistory = vi.fn()
  render(<WorkbenchFixture {...{ t, openSession, openHistory, projectCards, useSessionStatus }} projectTitle="Example"
    read={{ status: 'ready', projection }} transcript={<p>Lead reply</p>} onBack={vi.fn()} openRecord={vi.fn()} retry={vi.fn()} />)
  expect(screen.getByText('You')).toBeDefined()
  fireEvent.click(screen.getByRole('tab', { name: 'Agent details' }))
  expect(screen.getByText('Lead reply')).toBeDefined()
  expect(screen.queryByRole('region', { name: 'Collaboration feed' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Tasks and activity' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reviewer' }))
  expect(openSession).toHaveBeenCalledWith(session)
  fireEvent.click(screen.getByRole('button', { name: 'Sent to reviewer' }))
  expect(openSession).toHaveBeenLastCalledWith(session, 23)
  expect(screen.getByText('Original unavailable')).toBeDefined()
  const feed = screen.getByRole('region', { name: 'Collaboration feed' })
  fireEvent.click(within(feed).getByRole('combobox', { name: 'Members' }))
  fireEvent.click(within(feed).getByRole('option', { name: 'Reviewer' }))
  expect(within(feed).queryByText('Older clock')).toBeNull()
  fireEvent.click(within(feed).getByRole('combobox', { name: 'Event type' }))
  fireEvent.click(within(feed).getByRole('option', { name: 'Approval' }))
  expect(within(feed).getByText('No matching events')).toBeDefined()
  const trigger = screen.getByRole('button', { name: 'Review result' })
  trigger.focus()
  fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: 'Review result' })
  expect(within(dialog).getByText('report.md')).toBeDefined()
  expect(within(dialog).getByText('draft')).toBeDefined()
  fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
  await expect.poll(() => screen.queryByRole('dialog')).toBeNull()
  await expect.poll(() => document.activeElement).toBe(trigger)
  fireEvent.click(screen.getByRole('button', { name: 'Workspace history' }))
  expect(openHistory).toHaveBeenCalledOnce()
})

it('reports loading, empty, unavailable, offline and error while retaining the last projection', () => {
  const actions = {
    onBack: vi.fn(), openHistory: vi.fn(), openSession: vi.fn(), openRecord: vi.fn(), retry: vi.fn(), transcript: null, useSessionStatus,
  }
  const { rerender } = render(<WorkbenchFixture {...actions} t={t} projectCards={projectCards} read={{ status: 'loading' }} />)
  expect(screen.getByRole('status').textContent).toContain('Loading collaboration')
  rerender(<WorkbenchFixture {...actions} t={t} projectCards={projectCards} read={{ status: 'ready', projection: emptyWorkbench }} />)
  expect(screen.getByText(/No team messages yet/)).toBeDefined()
  fireEvent.click(screen.getByRole('tab', { name: 'Tasks and activity' }))
  rerender(<WorkbenchFixture {...actions} t={t} projectCards={projectCards} read={{ status: 'offline', projection }} />)
  expect(screen.getByRole('status').textContent).toContain('Connection lost')
  expect(screen.getByRole('button', { name: 'Review result' })).toBeDefined()
  rerender(<WorkbenchFixture {...actions} t={t} projectCards={projectCards} read={{ status: 'error', projection }} />)
  expect(screen.getByRole('status').textContent).toContain('Could not load collaboration')
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(actions.retry).toHaveBeenCalledOnce()
  rerender(<WorkbenchFixture {...actions} t={t} projectCards={projectCards} read={{ status: 'unavailable' }} />)
  expect(screen.getByRole('status').textContent).toContain('This workspace is unavailable')
  expect(screen.queryByRole('button', { name: 'Review result' })).toBeNull()
})
