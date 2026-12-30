// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ComponentProps } from 'react'
import type { ProjectTeamCommand, ProjectTeamCommandResult, WorkspaceProjectGraphTask } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ProjectTeamCommands } from '../src/client/ProjectTeamCommands.tsx'
import { graphEn } from '../src/client/project-graph-locales.ts'

const t = makeTranslate(graphEn)
const members: ComponentProps<typeof ProjectTeamCommands>['members'] = [{
  id: 'member-1', name: 'reviewer', phase: 'idle',
  session: { parentSessionId: 'lead' as SessionId, childSessionId: 'child' as SessionId, mode: 'continuable' },
}]
const parents: ComponentProps<typeof ProjectTeamCommands>['parents'] = [{
  id: 'task-1' as NonNullable<WorkspaceProjectGraphTask['id']>, title: 'Draft the plan',
}]
afterEach(cleanup)

it('fills an assigned task from a workflow template without changing permissions or calling the host', () => {
  const execute = vi.fn<(command: ProjectTeamCommand, signal: AbortSignal) => Promise<ProjectTeamCommandResult>>(async () => ({ kind: 'room-updated' }))
  render(<ProjectTeamCommands members={members} parents={parents} showAssignment defaultPermission="workspace-write"
    execute={execute} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: 'Assign team task' }))
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText('Workflow templates')).toBeDefined()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Review the change' }))
  expect(within(dialog).getByLabelText<HTMLInputElement>('Task title').value).toBe(graphEn['workbenchTemplate.review.title'])
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>('Task details').value).toBe(graphEn['workbenchTemplate.review.description'])
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>('Child task acceptance criterion (optional)').value).toBe(graphEn['workbenchTemplate.review.acceptance'])
  expect(execute).not.toHaveBeenCalled()
})
