/** One project file action at a time, with the existing workspace chooser as the only directory intake. */
import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  ProjectHistoryChange, ProjectHistoryDownload, ProjectHistoryRead, ProjectMemoryRead, ProjectMemoryResult,
  ProjectMemoryEdit, ProjectUsageRead,
} from '@deepseek-ai/dsh-api-session-controller/types'

type Transfer = Context['remote']['projectTransfer']

/** Local shelf operations. A caller owns cancellation until its modal closes. */
export interface ProjectDataActions {
  usage: (workspaceId: WorkspaceId, before: number | undefined, signal: AbortSignal) => Promise<ProjectUsageRead>
  memory: (workspaceId: WorkspaceId, start: number, signal: AbortSignal) => Promise<ProjectMemoryRead>
  changeMemory: (request: ProjectMemoryEdit, signal: AbortSignal) => Promise<ProjectMemoryResult>
  choose: (signal: AbortSignal) => Promise<WorkspaceId | undefined>
  preview: (file: File, signal: AbortSignal) => Promise<{ result: ProjectHistoryRead; text: string }>
  download: (workspaceId: WorkspaceId, history: boolean, signal: AbortSignal) => Promise<ProjectHistoryDownload>
  read: (workspaceId: WorkspaceId, signal: AbortSignal) => Promise<ProjectHistoryRead>
  restore: (workspaceId: WorkspaceId, text: string, sha256: string, signal: AbortSignal) => Promise<ProjectHistoryChange>
  remove: (workspaceId: WorkspaceId, sha256: string, signal: AbortSignal) => Promise<ProjectHistoryChange>
  confirm: (workspaceId: WorkspaceId, receipt: string, signal: AbortSignal) => Promise<ProjectHistoryChange>
}

async function value<T>(response: Promise<RemoteResult<T>>): Promise<T> {
  const result = await response
  if (!result.ok) throw new Error('Project data unavailable')
  return result.value
}

/**
 * Bind each user action to the live Host, checking the file limit before allocating a text buffer.
 * @param current - Service in the active connection.
 * @param choose - One directory request using the existing sidebar flow.
 * @returns Shelf actions without raw transport diagnostics.
 */
export function projectDataActions(current: () => Transfer | undefined, choose: ProjectDataActions['choose']): ProjectDataActions {
  const service = (): Transfer => {
    const active = current()
    if (!active) throw new Error('Project transfer unavailable')
    return active
  }
  return {
    choose,
    usage: (workspaceId, before, signal) => value(service().usage({
      workspaceId, limit: 20, ...(before === undefined ? {} : { before }),
    }, signal)),
    memory: (workspaceId, start, signal) => value(service().memory({ workspaceId, start }, signal)),
    changeMemory: (request, signal) => value(service().changeMemory(request, signal)),
    download: (workspaceId, history, signal) => value(service().download({ workspaceId, history }, signal)),
    read: (workspaceId, signal) => value(service().read({ workspaceId, receipt: true }, signal)),
    confirm: (workspaceId, receipt, signal) => value(service().confirm({ workspaceId, receipt }, signal)),
    restore: (workspaceId, text, sha256, signal) => value(service().restore({ workspaceId, text, sha256 }, signal)),
    remove: (workspaceId, sha256, signal) => value(service().forget({ workspaceId, sha256 }, signal)),
    preview: async (file, signal) => {
      const remote = service()
      const limit = await value(remote.maxFileBytes())
      signal.throwIfAborted()
      if (limit === 0) return { result: { kind: 'denied' }, text: '' }
      if (file.size > limit) return { result: { kind: 'too-large' }, text: '' }
      const bytes = await file.arrayBuffer()
      signal.throwIfAborted()
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch (error) {
        if (error instanceof TypeError) return { result: { kind: 'invalid' }, text: '' }
        throw error
      }
      const result = await value(remote.inspect({ text }, signal))
      return { result, text: result.kind === 'history' ? text : '' }
    },
  }
}
