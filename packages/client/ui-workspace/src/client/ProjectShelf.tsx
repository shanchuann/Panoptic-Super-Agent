/** Project book selection with the beUI Bookshelf spine-to-cover interaction. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ConnectionState } from '@deepseek-ai/dsh-client-connection/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceDeleteError } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import { BeUiBookshelf, Button, IconChevronLeftOutlineRegular, IconProjectAddOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, PropsHooks, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import { ProjectDataDialog } from './ProjectDataDialog.tsx'
import type { ProjectDataActions } from './project-data.ts'
import css from './ProjectShelf.module.css'
import toolbar from './ProjectToolbar.module.css'

type Props = PropsLocale<'projectGraph'> & Pick<PropsRuntime<'main'>, 'useWorkspaces' | 'useWorkspaceAccess' | 'useRemoteAccess'>
  & PropsHooks<{
    projectSelection: HostObservable<WorkspaceId | undefined>
    dataRequest: HostObservable<WorkspaceId | undefined>
    directoryFlow: HostObservable<boolean>
    connectionState: HostObservable<ConnectionState | undefined>
  }>
  & { openProject: (id: WorkspaceId) => void; back: () => void; addProject: () => void; retryList: () => void }
  & { projectData: ProjectDataActions; consumeRequest: () => void }
  & { deleteWorkspace: (workspaceId: WorkspaceId) => Promise<void> }

const COVERS = [
  { color: '#5b6248', ink: '#fafaf9', thickness: 38 },
  { color: '#2f3a4a', ink: '#fafaf9', thickness: 34 },
  { color: '#b5452f', ink: '#fafaf9', thickness: 28 },
  { color: '#e3d7b8', ink: '#1c1917', thickness: 52 },
  { color: '#1f4e79', ink: '#fafaf9', thickness: 48 },
  { color: '#3b3b3b', ink: '#fafaf9', thickness: 36 },
  { color: '#d9a93f', ink: '#1c1917', thickness: 30 },
  { color: '#3f6b4f', ink: '#fafaf9', thickness: 42 },
  { color: '#8a8174', ink: '#fafaf9', thickness: 32 },
  { color: '#7a3b2e', ink: '#fafaf9', thickness: 46 },
] as const

/**
 * Explain why the workspace list cannot be used yet without exposing a Host diagnostic.
 * @param props - current list state, connection status, and explicit recovery action.
 * @returns a live status with a retry button when the user can act.
 */
export function WorkspaceListStatus({ snapshot, offline, retry, t }: PropsLocale<'projectGraph'> & {
  snapshot: WorkspaceSnapshot
  offline?: boolean
  retry: () => void
}) {
  const failed = snapshot.state === 'error'
  return <div role="status" className={css.status}>
    <p>{t(offline ? 'boardOffline' : !failed ? 'shelfLoading'
      : snapshot.error?.code === 'remote-access/denied' ? 'shelfDenied' : 'shelfFailed')}</p>
    {offline && <p>{t('shelfReconnect')}</p>}
    {(offline || failed) && <Button variant="outline" onClick={retry}>{t('retry')}</Button>}
  </div>
}

/** Selected-book actions, split out so the workspace resource access hook is called for one real workspace. */
function ShelfSelection({ t, useWorkspaceAccess, workspaceId, path, dataAccess, onOpen, onData, onDelete }: {
  t: PropsLocale<'projectGraph'>['t']
  useWorkspaceAccess: PropsRuntime<'main'>['useWorkspaceAccess']
  workspaceId: WorkspaceId
  path: string
  dataAccess: boolean
  onOpen: () => void
  onData: () => void
  onDelete: () => void
}) {
  const canDelete = useWorkspaceAccess(workspaceId, 'workspace/delete')
  return <>
    <Button variant="primary" onClick={onOpen}>{t('shelfOpen')}</Button>
    <p title={path}>{path}</p>
    <div className={css.actions}>
      {dataAccess && <Button variant="outline" onClick={onData}>{t('dataTitle')}</Button>}
      {canDelete && <Button variant="outline" className={css.deleteAction} onClick={onDelete}>{t('shelfDelete')}</Button>}
    </div>
  </>
}

/**
 * Browse projects by book spine, preview the cover, and open the selected workspace.
 * @param props - current workspaces, selection, directory intake, and main view navigation.
 * @returns the project selection page.
 */
export function ProjectShelf({ t, useWorkspaces, useProjectSelection, useDirectoryFlow, useRemoteAccess,
  useConnectionState, openProject, back, addProject, retryList, projectData, useDataRequest, consumeRequest,
  useWorkspaceAccess, deleteWorkspace }: Props) {
  const snapshot = useWorkspaces(value => value)
  const connection = useConnectionState(value => value)
  const ready = snapshot.state === 'idle' && connection === 'connected'
  const items = ready ? snapshot.items : []
  const current = useProjectSelection(value => value) ?? items[0]?.workspaceId
  const available = useDirectoryFlow(value => value)
  const canCreate = useRemoteAccess('workspace/create')
  const dataAccess = useRemoteAccess('projectTransfer/read')
  const viewMemory = useRemoteAccess('projectTransfer/memory')
  const viewUsage = useRemoteAccess('projectTransfer/usage')
  const editMemory = useRemoteAccess('projectTransfer/changeMemory')
  const [data, setData] = useState<{ active: WorkspaceId | undefined }>()
  const [preview, setPreview] = useState<WorkspaceId | null>()
  const [deleteTarget, setDeleteTarget] = useState<{ workspaceId: WorkspaceId; title: string; path: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteCommittedId, setDeleteCommittedId] = useState<WorkspaceId | null>(null)
  const [deleted, setDeleted] = useState(false)
  const selected = items.find(item => item.workspaceId === (preview === undefined ? current : preview))
  const request = useDataRequest(value => value)
  useLayoutEffect(() => {
    if (!request || !ready) return
    consumeRequest()
    setPreview(request)
    setData({ active: request })
  }, [request, ready, consumeRequest])
  const room = useRef<HTMLDivElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!restoreFocus.current || !ready) return
    restoreFocus.current = false
    if (document.activeElement === document.body) room.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [ready, items.length])
  useEffect(() => {
    if (deleteCommittedId === null || items.some(item => item.workspaceId === deleteCommittedId)) return
    setDeleting(false)
    setDeleteCommittedId(null)
    setDeleteTarget(null)
    setPreview(null)
    setDeleted(true)
    restoreFocus.current = true
  }, [deleteCommittedId, items])
  const closeDelete = () => {
    if (deleting) return
    setDeleteTarget(null)
    setDeleteError(null)
  }
  const confirmDelete = () => {
    const target = deleteTarget
    if (deleting || target === null) return
    setDeleting(true)
    setDeleteCommittedId(null)
    setDeleteError(null)
    deleteWorkspace(target.workspaceId).then(() => {
      setDeleteCommittedId(target.workspaceId)
    }).catch((reason: unknown) => {
      setDeleting(false)
      if (reason instanceof Error && reason.name === 'WorkspaceDeleteError') {
        const { rpcError } = reason as WorkspaceDeleteError
        setDeleteError(t(rpcError.code === 'workspace/session-active' ? 'shelfDeleteActive' : 'shelfDeleteFailed'))
      } else {
        setDeleteError(t('shelfDeleteFailed'))
      }
    })
  }
  const books = items.map((workspace, index) => ({
    ...(COVERS[index % COVERS.length] ?? COVERS[0]),
    id: workspace.workspaceId,
    title: workspaceDisplayTitle(workspace.title, t('shelfDefault')),
    ...current === workspace.workspaceId ? { author: t('shelfCurrent') } : {},
  }))

  return (
    <main className={css.page} aria-labelledby="panoptic-project-shelf-title" onKeyDown={(event) => {
      if (data || event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (selected === undefined) back()
      else setPreview(null)
    }}>
      <ProjectToolbar leading={<>
        <Button variant="outline" className={toolbar.button} onClick={back}>
          <IconChevronLeftOutlineRegular size={14} />{t('shelfBack')}
        </Button>
        <h1 className={toolbar.title} id="panoptic-project-shelf-title">{t('shelf')}</h1>
      </>} trailing={available && canCreate && <Button variant="outline" className={toolbar.button}
        disabled={!ready} onClick={addProject}>
        <IconProjectAddOutlineRegular size={16} />{t('shelfNew')}
      </Button>} />
      <div className={css.room} ref={room}>
        <div className={css.stage}>
          {!ready ? <WorkspaceListStatus t={t} snapshot={snapshot} offline={connection === 'disconnected'}
            retry={() => { restoreFocus.current = true; retryList() }} /> : books.length > 0 ? (
            <BeUiBookshelf books={books.map(({ ink, ...book }) => ({ ...book, textColor: ink }))}
              value={selected?.workspaceId ?? null} height={356} fullSize coverRatio={.68} gap={6} openGap={28}
              labels={{ label: t('shelf'), bookWithAuthor: '{title}' }}
              onValueChange={(id) => {
                setPreview(items.find(item => item.workspaceId === id)?.workspaceId ?? null)
              }}
              onOpenBook={(id) => {
                const book = items.find(item => item.workspaceId === id)
                if (book !== undefined) {
                  setDeleted(false)
                  openProject(book.workspaceId)
                }
              }} />
          ) : <p className={css.empty} role="status">{t('shelfEmpty')}</p>}
        </div>

        <div className={css.selection}>
          {selected && <ShelfSelection t={t} useWorkspaceAccess={useWorkspaceAccess}
            workspaceId={selected.workspaceId} path={selected.path} dataAccess={ready && dataAccess}
            onOpen={() => { setDeleted(false); openProject(selected.workspaceId) }}
            onData={() => { setData({ active: selected.workspaceId }) }}
            onDelete={() => {
              setDeleted(false)
              setDeleteError(null)
              setDeleteTarget({
                workspaceId: selected.workspaceId,
                title: workspaceDisplayTitle(selected.title, t('shelfDefault')),
                path: selected.path,
              })
            }} />}
          {deleted && <p role="status" className={css.deleted}>{t('shelfDeleted')}</p>}
        </div>
      </div>
      {data && <ProjectDataDialog t={t} active={data.active} items={items} select={setPreview}
        viewMemory={viewMemory} editMemory={editMemory} viewUsage={viewUsage}
        actions={projectData} ready={ready} allowed={dataAccess} canChoose={canCreate && available}
        close={() => { setData(undefined) }} />}
      <Modal open={deleteTarget !== null} onClose={closeDelete} closeLabel={t('boardClose')} title={t('shelfDelete')}
        {...deleteTarget === null ? {} : { description: t('shelfDeleteDesc', { name: deleteTarget.title }) }}
        footer={<>
          <Button variant="outline" disabled={deleting} onClick={closeDelete}>{t('accountCancel')}</Button>
          <Button variant="outline" className={css.deleteAction} disabled={deleting} onClick={confirmDelete}>
            {t('shelfDelete')}
          </Button>
        </>}>
        {deleteTarget !== null && <p className={css.deletePath}>{t('shelfDeletePath', { path: deleteTarget.path })}</p>}
        {deleting && <div role="status" className={css.deleteStatus}>{t('shelfDeletePending')}</div>}
        {deleteError !== null && <div role="alert" className={css.deleteError}>{deleteError}</div>}
      </Modal>
    </main>
  )
}
