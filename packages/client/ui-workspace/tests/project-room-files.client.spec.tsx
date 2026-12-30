// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ProjectTeamCommand, ProjectTeamCommandResult, WorkspaceProjectGraph } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { ProjectRoomFiles } from '../src/client/ProjectRoomFiles.tsx'
import { graphEn } from '../src/client/project-graph-locales.ts'

type Artifact = NonNullable<WorkspaceProjectGraph['artifacts']>[number]
type SharedFile = NonNullable<WorkspaceProjectGraph['room']>['sharedFiles'][number]
const t = makeTranslate(graphEn)
const artifact = (id: string, path: string, version: number): Artifact => ({
  id: id as Artifact['id'], runId: 'run-1' as Artifact['runId'], path, version, sha256: 'a'.repeat(64), bytes: 12, status: 'delivered',
})
const shared = (artifact: Artifact, position: number): SharedFile => ({
  position, artifactId: artifact.id, path: artifact.path, version: artifact.version, sha256: artifact.sha256,
  ...(artifact.bytes === undefined ? {} : { bytes: artifact.bytes }), status: artifact.status,
})
afterEach(cleanup)

it('lists pinned room files and sends the owner share and unshare commands', async () => {
  const first = artifact('artifact-1', 'report.md', 1)
  const second = artifact('artifact-2', 'notes.md', 2)
  const execute = vi.fn<(command: ProjectTeamCommand, signal: AbortSignal) => Promise<ProjectTeamCommandResult>>(async () => ({ kind: 'room-updated' }))
  render(<ProjectRoomFiles files={[shared(first, 3)]} artifacts={[first, second]} execute={execute} t={t} />)
  expect(screen.getByText('Room files')).toBeDefined()
  expect(screen.getByText('report.md')).toBeDefined()
  expect(screen.getByText(/Version 1/)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: 'Unshare report.md version 1' }))
  await waitFor(() => { expect(execute).toHaveBeenCalledTimes(1) })
  expect(execute.mock.calls[0]?.[0]).toEqual({ kind: 'unshare-file', artifactId: first.id })
  const picker = screen.getByLabelText('Choose a project file to share')
  fireEvent.change(picker, { target: { value: second.id } })
  fireEvent.click(screen.getByRole('button', { name: 'Share' }))
  await waitFor(() => { expect(execute).toHaveBeenCalledTimes(2) })
  expect(execute.mock.calls[1]?.[0]).toEqual({ kind: 'share-file', artifactId: second.id })
})
