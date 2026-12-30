/**
 * Workspace plugin, browser half. Two registrations: WorkspaceBrowser fills
 * the sidebar shell's `sidebar.workspaces` hole (the whole browsing region),
 * and WorkspacePicker fills the conversation hero's picker hole
 * (`conversation.hero.workspace` — both hero forms). Both read real Host
 * Workspaces through the global useWorkspaces hook, and each declares its
 * own `single` directory-flow child hole for the composed picker package's
 * client half. WorkspaceBrowser additionally declares the two Session row
 * action lists, and this apply registers the shipped actions — pin, rename,
 * fork, archive, copy ID — into them the way any client plugin would, each
 * with its own behavior, plus the dialogs and the row-action notice into
 * `shell.overlay` (see the contract module doc). It also declares two
 * Session-row seats: the leading decoration a row renders only while its own
 * primary state is idle, and the section the row's hover card renders between
 * its relative time and its trailing status line. Export discipline:
 * packages/client/AGENTS.md.
 */
import type { SessionWorkbenchPermissionRequest, SessionWorkbenchWriteGrantRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { WorkspaceTeamCommandRequest } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions, SessionForkError, SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  IWorkspaces, SessionActivity, WorkspaceArchiveError, WorkspaceId, WorkspaceSnapshot,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RemoteEndpoint } from '@deepseek-ai/dsh-api-remote-access/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: pulls the Controller service merges.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls the Session root standard-hook merge.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import {
  type ArchiveSessionInjected, type ForkSessionInjected, menuOpenStateFactory, type PinSessionInjected,
  type SessionArchiveConfirmInjected, type SessionArchiveConfirmRequest,
  type RenameSessionInjected, type RowToast, type RowToastInjected, type RowToastState, type SessionRenameDialogInjected,
  type SessionIdInjected, type WorkspaceBrowserInjected, type WorkspacePickerInjected,
} from './contract/slots.ts'
import { createWorkspaceShortcutControls, installWorkspaceShortcuts } from './shortcuts.ts'
import { UiWorkspaceService } from './navigation.ts'
import { createWorkspaceViewStore, type ProjectView, type WorkbenchTab } from './stores.ts'
import { WorkspaceBrowser } from './rows/WorkspaceBrowser.tsx'
import { ArchiveSessionMenuItem, ArchiveSessionRowButton, SessionArchiveConfirmDialog } from './session-actions/ArchiveSession.tsx'
import { derive } from './session-actions/derived.ts'
import { ForkSessionMenuItem } from './session-actions/ForkSession.tsx'
import { PinSessionMenuItem, PinSessionRowButton } from './session-actions/PinSession.tsx'
import { RenameSessionMenuItem, SessionRenameDialog } from './session-actions/RenameSession.tsx'
import { RowActionToast } from './session-actions/RowActionToast.tsx'
import { registerToasts } from './toast/register.ts'
import { SessionIdMenuItem } from './session-actions/SessionId.tsx'
import { WorkspacePicker } from './WorkspacePicker.tsx'
import { ProjectGraph, ProjectGraphZoom, defaultGraphCamera, type GraphCamera } from './ProjectGraph.tsx'
import { ProjectTimelineLauncher } from './ProjectTimeline.tsx'
import { ProjectBoardLauncher } from './ProjectBoard.tsx'
import { ProjectSideQuestions } from './ProjectSideQuestions.tsx'
import { ProjectWorkbenchLauncher } from './ProjectWorkbench.tsx'
import { disabledWorkbench, type WorkbenchSnapshot } from './project-workbench.ts'
import { ProjectInboxLauncher, type ProjectInboxCount } from './ProjectInbox.tsx'
import { ProjectAccountSettings } from './ProjectAccountSettings.tsx'
import { ProjectDirectoryIntake } from './rows/ProjectDirectoryIntake.tsx'
import { AccountBalances } from './AccountBalances.tsx'
import { SettingsOverview } from './SettingsOverview.tsx'
import { PondSettings } from './graph-pond/PondSettings.tsx'
import { ProjectSearch } from './ProjectSearch.tsx'
import { ProjectShelf } from './ProjectShelf.tsx'
import { projectDataActions } from './project-data.ts'
import type { MainPanelId, ProjectHistoryNode } from '@deepseek-ai/dsh-client-ui-layout/client'
import { graphEn, graphZh } from './project-graph-locales.ts'
import { en, ja, es, fr, de, ru, pt, zh, type WorkspaceKey } from './locales.ts'

export type { StartSessionOptions, UiWorkspace } from './navigation.ts'
export type {
  DirectoryFlowOwnerProps, DirectoryFlowSlotName, DirectoryPickingHooks, DirectoryPickingInjected,
  MenuOpenState, RowToast, SessionRenameTarget, SessionRowOwnerProps, UseMenuOpenState, WorkspaceBrowserInjected,
  SessionRowScheduleOwnerProps,
  WorkspaceBrowserProps,
  WorkspacePickerInjected, WorkspacePickerProps,
} from './contract/slots.ts'
export type { WorkspaceKey } from './locales.ts'
export type { WorkbenchEvent, WorkbenchProjection, WorkbenchRead, WorkbenchSnapshot, WorkbenchSource } from './project-workbench.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface GlobalStandardProps {
    /** Selector hook over the pure Workspace Controller snapshot. */
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    /** Whether the current Peer may call `action` on one Workspace resource. */
    useWorkspaceAccess: (workspaceId: WorkspaceId, action: RemoteEndpoint) => boolean
  }

  interface LocaleNamespaceMap {
    /** The workspace browsing region and pick/create flow copy. */
    workspace: WorkspaceKey
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    workspaceOperation: unknown
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'workspace'

/**
 * Required services (cordis fiber inject). The target slots are declared by
 * the ui-sidebar / ui-conversation applies, whose activation order relative
 * to this one is NOT constrained: dsh.client.inject edges are informational
 * (loading/prefetch metadata, never apply sequencing) and neither owner
 * provides a waitable service. apply therefore depends on each slot
 * declaration through `slots.inject()` instead of assuming order.
 */
export const inject = [
  'slots', 'sessions', 'workspaces', 'connection', 'locale', 'remote', 'remote.directoryPicker', 'layout', 'shortcuts', 'remoteAccess',
]

/**
 * Register the browser and picker once their slot declarations are on the
 * ledger. Inject factories return plain callbacks; data reads use the
 * framework's global hooks.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  const projectHome = (globalThis as { __PANOPTIC_PROJECT_HOME__?: boolean }).__PANOPTIC_PROJECT_HOME__ === true
  const sessions = ctx.get('sessions') as ISessions
  const workspaces = ctx.get('workspaces') as IWorkspaces
  const connection = ctx.get('connection') as ConnectionHandle
  // One viewing-store instance, created here as ui-layout does for its layout
  // store: the browser declares the handle, and the UiWorkspace service writes
  // view order through the same instance the renderer hands the browser.
  const viewHandle = createWorkspaceViewStore()
  const viewInstance = viewHandle.create()
  const viewStore: typeof viewHandle = { ...viewHandle, create: () => viewInstance }
  const rowToast = createSnapshotStore<RowToastState | null>(null)
  let toastSeq = 0
  const notify = (toast: RowToast): void => { rowToast.set({ ...toast, seq: ++toastSeq }) }
  const shortcutControls = createWorkspaceShortcutControls()
  const shelfPanel = 'panoptic-project-shelf' as MainPanelId
  const requestNewProject = (): void => {
    if (workspaces.list.getSnapshot().state !== 'idle' || connection.state.getSnapshot() !== 'connected') {
      ctx.layout.selectPanel(shelfPanel)
      return
    }
    shortcutControls.add()
  }
  const retryList = (): void => {
    if (connection.state.getSnapshot() === 'disconnected') connection.reconnect()
    else workspaces.retryList()
  }
  const uiWorkspace = new UiWorkspaceService(
    ctx, ctx.remote.directoryPicker, workspaces, sessions, viewInstance.actions, notify, projectHome,
    projectHome ? requestNewProject : undefined,
    projectHome ? shelfPanel : undefined,
  )
  ctx.slots.provideRoot({
    hooks: { workspaces: workspaces.list },
    keyedHooks: {
      workspaceAccess: (workspaceId, action) => action === undefined
        ? undefined
        : ctx.remoteAccess.source('workspace', workspaceId, action),
    },
  })
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-workspace: dictionaries')
  const graphSelection = createSnapshotStore<WorkspaceId | undefined>(undefined)
  const projectView = createSnapshotStore<ProjectView | undefined>(undefined)
  if (projectHome) ctx.effect(() => {
    let inRoom = false
    const stop = projectView.subscribe(() => {
      const view = projectView.getSnapshot()
      const next = view?.kind === 'workbench' || view?.returnTo === 'workbench'
      if (next === inRoom) return
      inRoom = next
      ctx.layout.toggleSidebar(!inRoom)
    })
    return () => {
      stop()
      if (inRoom) ctx.layout.toggleSidebar(true)
    }
  }, 'ui-workspace: fold the sidebar during collaboration')
  const workbenchSnapshot = createSnapshotStore<WorkbenchSnapshot>(disabledWorkbench)
  const inboxCount = createSnapshotStore<ProjectInboxCount | undefined>(undefined)
  const dataRequest = createSnapshotStore<WorkspaceId | undefined>(undefined)
  const projectCamera = createSnapshotStore<GraphCamera>(defaultGraphCamera)
  const updateCamera = (update: (camera: GraphCamera) => GraphCamera): void => {
    projectCamera.set(update(projectCamera.getSnapshot()))
  }
  const showProjectGraph = (id?: WorkspaceId): void => {
    if (id !== graphSelection.getSnapshot()) projectCamera.set(defaultGraphCamera)
    graphSelection.set(id)
    projectView.set(undefined)
    ctx.layout.locateProjectHistory()
    // The workspace snapshot may already have started opening its primary conversation.
    if (ctx.layout.panelInfo.getSnapshot().activePanelId !== null) ctx.layout.selectPanel(null)
  }
  const closeProjectView = (): void => {
    const view = projectView.getSnapshot()
    projectView.set(view?.returnTo === 'workbench' ? {
      workspaceId: view.workspaceId, kind: 'workbench',
      ...view.workbenchTab === undefined ? {} : { workbenchTab: view.workbenchTab },
    } : undefined)
  }
  const openProjectView = (kind: ProjectView['kind']): void => {
    const items = workspaces.list.getSnapshot().items
    const workspaceId = (items.find(item => item.workspaceId === graphSelection.getSnapshot()) ?? items[0])?.workspaceId
    if (workspaceId === undefined) return
    ctx.layout.locateProjectHistory()
    graphSelection.set(workspaceId)
    projectView.set({ workspaceId, kind })
    ctx.layout.selectPanel(null)
  }
  if (projectHome) ctx.inject(['remote.workspace'], (graphCtx) => {
    let workbenchSession: Context['remote']['session'] | undefined
    graphCtx.inject(['remote.session'], (sessionCtx) => {
      sessionCtx.effect(() => {
        workbenchSession = sessionCtx.remote.session
        return () => { workbenchSession = undefined }
      })
    })
    graphCtx.inject(['projectWorkbench'], (workbenchCtx) => {
      const source = workbenchCtx.projectWorkbench.snapshot
      workbenchCtx.on('session/open-room', (id) => {
        if (source.getSnapshot().enabled) {
          graphSelection.set(id)
          openProjectView('workbench')
        }
      })
      workbenchCtx.on('workspace/team-message-sent', (id) => {
        const current = projectView.getSnapshot()
        if (current !== undefined || !source.getSnapshot().projects.has(id)) return
        const selected = graphSelection.getSnapshot() ?? workspaces.list.getSnapshot().items[0]?.workspaceId
        if (selected === id && ctx.layout.panelInfo.getSnapshot().activePanelId === null) openProjectView('workbench')
      })
      const publish = (snapshot: WorkbenchSnapshot): void => {
        workbenchSnapshot.set(snapshot)
        const view = projectView.getSnapshot()
        if (!snapshot.enabled && (view?.kind === 'workbench' || view?.returnTo === 'workbench')) {
          projectView.set(undefined)
          if (ctx.layout.panelInfo.getSnapshot().projectHistory?.inWorkbench === true) ctx.layout.locateProjectHistory()
        }
      }
      workbenchCtx.effect(() => {
        const refresh = (): void => { publish(source.getSnapshot()) }
        const select = () => {
          const view = projectView.getSnapshot()
          workbenchCtx.projectWorkbench.selectRoom?.(view?.kind === 'workbench' || view?.returnTo === 'workbench'
            ? view.workspaceId : undefined)
        }
        const stopSelection = projectView.subscribe(select)
        const unsubscribe = source.subscribe(refresh)
        select()
        refresh()
        return () => {
          stopSelection()
          unsubscribe()
          publish(disabledWorkbench)
        }
      })
    })
    graphCtx.effect(() => graphCtx.locale.register('projectGraph', { zh: graphZh, en: graphEn }), 'project graph dictionaries')
    graphCtx.inject(['remote.projectSide'], (sideCtx) => {
      sideCtx.slots.inject('conversation.input.right', () => sideCtx.slots.register({
        name: 'conversation.input.right', id: 'project-side-questions', locale: 'projectGraph', order: 10,
        inject: () => ({
          request: async (input: import('@deepseek-ai/dsh-api-session-controller/types').ProjectSideRequest, signal: AbortSignal) => {
            const result = await sideCtx.remote.projectSide.request(input, signal)
            return result.ok ? result.value : { kind: 'unknown' } as const
          },
        }),
      }, ProjectSideQuestions))
    })
    const graphText = graphCtx.locale.bind('projectGraph')
    graphCtx.slots.inject('settings.section', () => graphCtx.slots.register({
      name: 'settings.section', id: 'pcs-settings-home', order: -100, locale: 'projectGraph',
      label: () => graphText('settingsHome'),
      inject: () => ({ refreshProjections: (id: SessionId) => sessions.refreshProjections(id) }),
    }, SettingsOverview))
    graphCtx.slots.inject('settings.section', () => graphCtx.slots.register({
      name: 'settings.section', id: 'pcs-koi-pond', order: 15, locale: 'projectGraph',
      label: () => graphText('pondTitle'),
    }, PondSettings))
    graphCtx.slots.inject('settings.section', () => graphCtx.slots.register({
      name: 'settings.section', id: 'pcs-account-balances', order: 80, locale: 'projectGraph',
      label: () => graphText('accountBalances'),
    }, AccountBalances))
    graphCtx.slots.inject('settings.section', () => graphCtx.slots.register({
      name: 'settings.section', id: 'project-account', order: 80, locale: 'projectGraph',
      label: () => graphText('balanceNav'),
      inject: () => ({ hooks: { projectSelection: graphSelection } }),
    }, ProjectAccountSettings))
    const readWorkbenchRecords = async (workspaceId: WorkspaceId, signal: AbortSignal, entering: boolean) => {
      if (workbenchSession === undefined) return null
      const result = await workbenchSession.workbenchRecords({ workspaceId, entering }, signal)
      if (!result.ok) throw new Error(result.error.message)
      if (!signal.aborted) graphCtx.emit('workspace/peer-roster', workspaceId, result.value?.peers?.agents)
      return result.value
    }
    graphCtx.slots.inject('conversation.projectGraph', () => {
      return graphCtx.slots.register({ name: 'conversation.projectGraph', locale: 'projectGraph', inject: () => ({
        hooks: { projectGraphSelection: graphSelection, projectCamera, projectView, workbenchSnapshot },
        retryList,
        updateCamera,
        closeProjectView,
        readArtifact: async (request: import('@deepseek-ai/dsh-api-session-controller/types').ProjectArtifactRequest, signal: AbortSignal) => {
          if (!workbenchSession) throw new Error('Session service unavailable')
          const result = await workbenchSession.projectArtifact(request, signal)
          if (!result.ok) throw new Error(result.error.message)
          return result.value
        },
        reviewArtifact: async (request: import('@deepseek-ai/dsh-api-session-controller/types').ProjectReportRequest,
          signal: AbortSignal) => {
          if (!transfer) return { kind: 'unavailable' } as const
          const result = await transfer.reviewArtifact(request, signal)
          return result.ok ? result.value : { kind: 'unknown' } as const
        },
        routerAction: async (request: import('@deepseek-ai/dsh-api-session-controller/types').RouterActionRequest) => {
          if (!workbenchSession) return false
          const result = await workbenchSession.routerAction(request)
          return result.ok
        },
        publishInboxCount: (value: ProjectInboxCount) => { inboxCount.set(value) },
        openData: (id: WorkspaceId) => {
          dataRequest.set(id)
          ctx.layout.selectPanel(shelfPanel)
        },
        closeHistory: () => {
          graphCtx.layout.locateProjectHistory()
        },
        workbench: {
          openHistory: (workspaceId: WorkspaceId) => {
            const view = projectView.getSnapshot()
            if (view?.workspaceId === workspaceId) projectView.set({ ...view, kind: 'timeline', returnTo: 'workbench' })
          },
          selectTab: (tab: WorkbenchTab) => {
            const view = projectView.getSnapshot()
            if (view?.kind === 'workbench') projectView.set({ ...view, workbenchTab: tab })
          },
          openSession: (session: SessionTarget, seq?: number) => { uiWorkspace.openSession(session, seq ?? null, true) },
          returnToLead: (lead: SessionId) => {
            uiWorkspace.openSession(lead)
            graphCtx.layout.locateProjectHistory()
          },
          retry: (workspaceId: WorkspaceId) => { graphCtx.get('projectWorkbench')?.retry(workspaceId) },
          readRecords: readWorkbenchRecords,
          grantWrite: async (request: SessionWorkbenchWriteGrantRequest, signal: AbortSignal) => {
            if (workbenchSession === undefined) throw new Error('Project workbench is unavailable')
            const result = await workbenchSession.grantWorkbenchWrite(request, signal)
            if (!result.ok) throw new Error(result.error.message)
          },
          execute: async (request: WorkspaceTeamCommandRequest, signal: AbortSignal) => {
            const result = await graphCtx.remote.workspace.teamCommand(request, signal)
            if (!result.ok) throw result.error
            return result.value
          },
          setPermission: async (request: SessionWorkbenchPermissionRequest, signal: AbortSignal) => {
            if (workbenchSession === undefined) throw new Error('Project workbench is unavailable')
            const result = await workbenchSession.setWorkbenchPermission(request, signal)
            if (!result.ok) throw new Error(result.error.message)
          },
        },
        openConversation: (id: WorkspaceId, seq?: number | null, node?: ProjectHistoryNode) => {
          void uiWorkspace.openProjectTrace(id, seq, node).catch((error: unknown) => { console.warn('project conversation could not open:', error) })
        },
        readGraph: async (id: WorkspaceId, signal: AbortSignal) => {
          const result = await graphCtx.remote.workspace.projectGraph(id, signal)
          if (!result.ok && (result.error.code === 'workspace/not-found' || result.error.code === 'remote-access/denied')) {
            return 'unavailable' as const
          }
          if (!result.ok) throw result.error
          if (!signal.aborted && result.value.room) graphCtx.get('projectWorkbench')?.excludeMembers?.(id, result.value.room.removed)
          return result.value
        },
      }) }, ProjectGraph)
    })
    graphCtx.slots.inject('sidebar.settings.trailing', () => graphCtx.slots.register({
      name: 'sidebar.settings.trailing', locale: 'projectGraph',
      inject: () => ({ updateCamera, hooks: { projectCamera, projectView } }),
    }, ProjectGraphZoom))
    graphCtx.slots.inject('sidebar.project.search', () => graphCtx.slots.register({
      name: 'sidebar.project.search', locale: 'projectGraph',
      inject: () => ({
        openProject: showProjectGraph,
        settings: () => {
          const rows: { id: string; label: string; onSelect: () => void }[] = []
          graphCtx.emit('settings/search-sections', (id, label, onSelect) => { rows.push({ id, label, onSelect }) })
          return rows
        },
        files: (id: SessionId, query: string, signal: AbortSignal) =>
          graphCtx.bail('conversation/search-files', id, query, signal) ?? Promise.resolve([]),
      }),
    }, ProjectSearch))
    graphCtx.slots.inject('sidebar.project.workbench', () => graphCtx.slots.register({
      name: 'sidebar.project.workbench', locale: 'projectGraph',
      inject: () => ({ hooks: { projectView, workbenchSnapshot }, openWorkbench: () => { openProjectView('workbench') } }),
    }, ProjectWorkbenchLauncher))
    graphCtx.slots.inject('sidebar.project.board', () => graphCtx.slots.register({
      name: 'sidebar.project.board', locale: 'projectGraph',
      inject: () => ({ hooks: { projectView }, openBoard: () => { openProjectView('board') } }),
    }, ProjectBoardLauncher))
    graphCtx.slots.inject('sidebar.project.inbox', () => graphCtx.slots.register({
      name: 'sidebar.project.inbox', locale: 'projectGraph',
      inject: () => ({
        hooks: { projectView, projectGraphSelection: graphSelection, inboxCount },
        openInbox: () => { openProjectView('inbox') },
      }),
    }, ProjectInboxLauncher))
    graphCtx.slots.inject('sidebar.project.timeline', () => graphCtx.slots.register({
      name: 'sidebar.project.timeline', locale: 'projectGraph',
      inject: () => ({ hooks: { projectView }, openTimeline: () => { openProjectView('timeline') } }),
    }, ProjectTimelineLauncher))
  })

  const searchSessions: WorkspaceBrowserInjected['searchSessions'] = async (query, signal) => {
    const result = await sessions.search(query, signal)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }

  // Stable per-surface occupancy sources (the renderer's hook cache keys by
  // source identity): true while the surface's directory-flow hole is filled.
  const flowSource = (hole: 'sidebar.workspaces.directoryFlow' | 'conversation.hero.workspace.directoryFlow'): HostObservable<boolean> => ({
    getSnapshot: () => ctx.slots.entries(hole).length > 0,
    subscribe: listener => ctx.slots.subscribe(hole, listener),
  })
  const browserFlowSource = flowSource('sidebar.workspaces.directoryFlow')
  let transfer: Context['remote']['projectTransfer'] | undefined
  if (projectHome) ctx.inject(['remote.projectTransfer'], (owner) => {
    owner.effect(() => {
      transfer = owner.remote.projectTransfer
      return () => { transfer = undefined }
    })
  })
  let destination: ((id?: WorkspaceId) => void) | undefined
  const projectData = projectDataActions(() => transfer, (signal) => {
    const shortcut = shortcutControls.state.getSnapshot()
    if (signal.aborted || destination || shortcut.addRequested || shortcut.directoryBusy
      || connection.state.getSnapshot() !== 'connected' || workspaces.list.getSnapshot().state !== 'idle'
      || !browserFlowSource.getSnapshot()) return Promise.resolve(undefined)
    return new Promise((resolve) => {
      const finish = (id?: WorkspaceId) => {
        signal.removeEventListener('abort', cancelled)
        destination = undefined
        resolve(signal.aborted ? undefined : id)
      }
      const cancelled = () => {
        if (shortcutControls.state.getSnapshot().directoryBusy) {
          // The picker still owns a result. Consume it without opening a project after the shelf closed.
          resolve(undefined)
          return
        }
        shortcutControls.closeAdd()
        finish()
      }
      destination = finish
      signal.addEventListener('abort', cancelled, { once: true })
      shortcutControls.add()
    })
  })
  const pickedProject = (id?: WorkspaceId): void => {
    if (destination) destination(id)
    else showProjectGraph(id)
  }
  const directoryBusy = (busy: boolean): void => {
    const wasBusy = shortcutControls.state.getSnapshot().directoryBusy
    shortcutControls.directoryBusy(busy)
    if (wasBusy && !busy) destination?.()
  }
  if (projectHome) ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: shelfPanel, locale: 'projectGraph', inject: () => ({
      hooks: { projectSelection: graphSelection, directoryFlow: browserFlowSource, connectionState: connection.state, dataRequest },
      consumeRequest: () => { dataRequest.set(undefined) },
      projectData,
      deleteWorkspace: async (workspaceId: WorkspaceId) => { await workspaces.delete(workspaceId) },
      retryList,
      openProject: showProjectGraph,
      back: () => { ctx.layout.selectPanel(null) },
      addProject: requestNewProject,
    }),
  }, ProjectShelf))
  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  const pickerFlowSource = flowSource('conversation.hero.workspace.directoryFlow')
  const openSession: WorkspaceBrowserInjected['open'] = (sessionId) => {
    uiWorkspace.openSession(sessionId)
  }
  // Registry-global sets as Sets, rebuilt only when the Workspace snapshot changes.
  const pinnedSet = derive(workspaces.list, snapshot => new Set<SessionId>(snapshot.pinnedSessionIds))
  const archivedSet = derive(workspaces.list, snapshot => new Set<SessionId>(snapshot.archivedSessionIds))
  // Plugin-private facts the row actions and their overlay surfaces share:
  // the pending rename request and the notice on display. Each business
  // writes through its own injected callback and the surface reads through
  // its bound hook.
  const renameRequest = derive(shortcutControls.state, state => state.renameTarget)
  const archiveRequest = createSnapshotStore<SessionArchiveConfirmRequest | null>(null)
  const requestSessionRename = shortcutControls.rename
  const unarchiveSession = (sessionId: SessionId): void => {
    uiWorkspace.unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }
  const renameSession: SessionRenameDialogInjected['renameSession'] = async (sessionId, title) => {
    const result = await sessions.using(
      sessionId,
      { source: 'workspaceOperation' },
      reference => reference.binding.session.rename(title),
    )
    if (!result.ok) throw new Error(result.error.message)
  }
  const pinInjected = (): PinSessionInjected => ({
    hooks: { pinned: pinnedSet, archived: archivedSet },
    // Pin failures surface as a notice: nothing else on the surface moves, so
    // a silent failure would read as a dead action.
    pinSession: (sessionId) => {
      uiWorkspace.pinSession(sessionId).catch(() => { notify({ kind: 'pinFailed' }) })
    },
    unpinSession: (sessionId) => {
      uiWorkspace.unpinSession(sessionId).catch(() => { notify({ kind: 'unpinFailed' }) })
    },
  })
  const archiveInjected = (): ArchiveSessionInjected => ({
    hooks: { archived: archivedSet },
    // Archive preserves the log and the account position, so a quiet Session
    // needs no confirmation; the notice offers undo and the archived filter.
    // The Host's refusal for running work is the one case that asks first:
    // the confirmation names that work and offers to stop it.
    archiveSession: (sessionId) => {
      uiWorkspace.archiveSession(sessionId).then(() => {
        notify({ kind: 'archived', sessionId })
      }).catch((reason: unknown) => {
        const activity = activeSessionRefusal(reason)
        if (activity === undefined) {
          console.warn('session archive rejected:', reason)
          return
        }
        const displayTitle = sessions.list.getSnapshot().byId[sessionId]?.displayTitle ?? sessionId
        archiveRequest.set({ sessionId, displayTitle, activity })
      })
    },
    unarchiveSession,
  })
  installWorkspaceShortcuts(ctx, uiWorkspace, shortcutControls, archiveInjected().archiveSession,
    (reason) => { notify({ kind: 'shortcutForkFailed', reason }) })
  const archiveConfirmInjected = (): SessionArchiveConfirmInjected => ({
    hooks: { archiveRequest },
    settleSessionArchive: () => { archiveRequest.set(null) },
    stopAndArchiveSession: async (sessionId) => {
      await uiWorkspace.archiveSession(sessionId, { stopActivity: true })
      notify({ kind: 'stoppedAndArchived', sessionId })
    },
  })
  const forkInjected = (): ForkSessionInjected => ({
    forkSession: (sessionId) => {
      uiWorkspace.forkSession(sessionId, (childId) => {
        ctx.get('productAnalytics')?.track('branch_session_click', { session_id: childId, parent_session_id: sessionId, click_position: 'sidebar' })
      }, { allowMigration: false }).catch((error: unknown) => {
        if (error instanceof Error && error.name === 'SessionForkError'
          && (error as SessionForkError).rpcError.code === 'session/migration-required') {
          notify({ kind: 'forkRequiresOpen', sessionId })
        }
      })
    },
  })
  const sessionIdInjected = (): SessionIdInjected => ({
    copySessionId: async (sessionId) => {
      const copied = await writeClipboard(sessionId)
      notify({ kind: copied ? 'sessionIdCopied' : 'sessionIdCopyFailed' })
    },
  })
  const renameInjected = (): RenameSessionInjected => ({ requestSessionRename })
  const renameDialogInjected = (): SessionRenameDialogInjected => ({
    hooks: { renameRequest },
    settleSessionRename: shortcutControls.closeRename,
    renameSession,
  })
  const toastActions = {
    undoArchive: unarchiveSession,
    showArchived: () => { viewInstance.actions.setArchivedFilter('show') },
    openForkSource: (sessionId: SessionId) => {
      if (workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) {
        notify({ kind: 'archivedNotOpenable' })
        return
      }
      openSession(sessionId)
    },
  }
  registerToasts(ctx, viewStore, toastActions)
  const rowToastInjected = (): Pick<RowToastInjected, 'hooks' | 'dismissToast'> => ({
    hooks: { toast: rowToast },
    dismissToast: () => { rowToast.set(null) },
  })
  const browserInjected = (): WorkspaceBrowserInjected => ({
    // Explicit group actions keep their target; unscoped New Session inherits
    // the current Session Workspace before the recent-Workspace fallback.
    startSession: (workspaceId, options) => { uiWorkspace.startSession(workspaceId, options) },
    ...(projectHome ? { showProjectGraph: pickedProject } : {}),
    open: openSession,
    searchSessions,
    searchResultLimit: sessions.searchResultLimit,
    requestSessionRename,
    notifyArchivedNotOpenable: () => { notify({ kind: 'archivedNotOpenable' }) },
    renameWorkspace: async (workspaceId, title) => { await workspaces.rename(workspaceId, title) },
    deleteWorkspace: async (workspaceId) => { await workspaces.delete(workspaceId) },
    insertWorkspaceBefore: async (workspaceId, beforeWorkspaceId) => {
      await workspaces.insertBefore(workspaceId, beforeWorkspaceId)
    },
    unarchiveSession: async (sessionId) => { await uiWorkspace.unarchiveSession(sessionId) },
    createWorkspace: input => workspaces.create(input),
    requestSearch: shortcutControls.search,
    requestAddWorkspace: shortcutControls.add,
    closeAddWorkspace: shortcutControls.closeAdd,
    setDirectoryBusy: directoryBusy,
    hooks: { directoryFlow: browserFlowSource, hostInfo, workspaceShortcuts: shortcutControls.state, shortcuts: ctx.shortcuts.catalog },
  })
  const pickerInjected = (): WorkspacePickerInjected => ({
    createWorkspace: input => workspaces.create(input),
    hooks: { directoryFlow: pickerFlowSource },
  })
  // Each registration declares its owned children in the same call; slot
  // injection follows both the owner and declaration HMR lifetimes.
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces',
      children: {
        'sidebar.workspaces.directoryFlow': { kind: 'single', scope: 'root' },
        // Every row entry reads the menu's open state through a hook bound
        // from the row's render occurrence (the owner passes the state pair
        // as hookContext).
        'sidebar.workspaces.session.menu.item': {
          kind: 'list', scope: 'root', inject: { hooks: { menuOpenState: menuOpenStateFactory, shortcuts: ctx.shortcuts.catalog } },
        },
        'sidebar.workspaces.session.row.action': { kind: 'list', scope: 'root' },
        'sidebar.session.row.leading': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.trailing': { kind: 'list', scope: 'root', inline: true },
        'sidebar.session.row.hover': { kind: 'list', scope: 'root' },
      },
      store: viewStore,
      inject: browserInjected,
      locale: NS,
    },
    projectHome ? ProjectDirectoryIntake : WorkspaceBrowser,
  ))
  // The shipped row actions take the same route as a plugin's: `slots.inject`
  // waits for the browser registration above to declare each list, and the
  // entries leave with it. Explicit orders leave room for plugin entries.
  ctx.slots.inject('sidebar.workspaces.session.menu.item', function* () {
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'pin', order: 100, locale: NS, inject: pinInjected }, PinSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'rename', order: 200, locale: NS, inject: renameInjected }, RenameSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'fork', order: 300, locale: NS, inject: forkInjected }, ForkSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'archive', order: 400, locale: NS, inject: archiveInjected }, ArchiveSessionMenuItem)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.menu.item', id: 'session-id', order: 450, locale: NS, inject: sessionIdInjected }, SessionIdMenuItem)
  })
  ctx.slots.inject('sidebar.workspaces.session.row.action', function* () {
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.row.action', id: 'archive', order: 100, locale: NS, inject: archiveInjected }, ArchiveSessionRowButton)
    yield ctx.slots.register({ name: 'sidebar.workspaces.session.row.action', id: 'pin', order: 200, locale: NS, inject: pinInjected }, PinSessionRowButton)
  })
  // The surfaces the actions raise live in the frame-wide layer: they must
  // outlive the row menu the action sat in.
  ctx.slots.inject('shell.overlay', function* () {
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-rename', locale: NS, inject: renameDialogInjected,
    }, SessionRenameDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.session-archive', locale: NS, inject: archiveConfirmInjected,
    }, SessionArchiveConfirmDialog)
    yield ctx.slots.register({
      name: 'shell.overlay', id: 'workspace.row-toast', inject: rowToastInjected,
      children: { 'workspace.toast': { kind: 'keyed', scope: 'root' } },
    }, RowActionToast)
  })
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register(
    {
      name: 'conversation.hero.workspace',
      children: { 'conversation.hero.workspace.directoryFlow': { kind: 'single', scope: 'root' } },
      inject: pickerInjected,
      locale: NS,
    },
    WorkspacePicker,
  ))
}

/**
 * The activity a Host `workspace/session-active` refusal reported, or nothing
 * for any other failure. The class identity check goes by name: client plugin
 * bundles do not share error-class identity.
 */
function activeSessionRefusal(reason: unknown): readonly SessionActivity[] | undefined {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceArchiveError') return undefined
  const { rpcError } = reason as WorkspaceArchiveError
  return rpcError.code === 'workspace/session-active' ? rpcError.details.activity : undefined
}
