/** Search registered Workspaces through the same project selection action as the bookshelf. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { useEffect, useState } from 'react'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { CommandPalette, CommandPaletteTrigger } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

type Props = PropsRuntime<'sidebar.project.search'> & PropsLocale<'projectGraph'> & {
  settings: () => { id: string; label: string; onSelect: () => void }[]
  files: (id: SessionId, query: string, signal: AbortSignal) => Promise<{ path: string; open: () => void }[]>
  openProject: (id: WorkspaceId) => void
}

/**
 * @param props - authorized workspace catalog, sidebar width and project navigator.
 * @returns project search launcher and keyboard-navigable results.
 */
export function ProjectSearch({ t, wide, useWorkspaces, useSessions, openProject, settings, files }: Props) {
  const [open, setOpen] = useState(false)
  const { items, phase } = useWorkspaces(snapshot => snapshot)
  const label = t('searchProjects')
  const [query, setQuery] = useState('')
  const [failed, setFailed] = useState(false)
  const id = useSessions(s => s.ids.find(key => (s.byId[key]?.retainedBy.mainView ?? 0) > 0))
  const [matches, setMatches] = useState<Awaited<ReturnType<Props['files']>>>([])
  useEffect(() => {
    setMatches([])
    setFailed(false)
    if (!open || !query.trim() || id === undefined) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void files(id, query.trim(), controller.signal).then((rows) => {
        if (!controller.signal.aborted) setMatches(rows)
      }, () => { if (!controller.signal.aborted) setFailed(true) })
    }, 150)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [id, open, query, files])
  const commands = items.map(item => ({
    id: item.workspaceId, group: t('shelf'),
    label: workspaceDisplayTitle(item.title, t('shelfDefault')),
    keywords: [item.path],
    onSelect: () => { openProject(item.workspaceId) },
  }))
  return <>
    <CommandPaletteTrigger label={label} wide={wide} open={open} onClick={() => { setOpen(true) }} />
    <CommandPalette open={open} onOpenChange={(next) => { setOpen(next); setQuery('') }}
      onQueryChange={setQuery} shortcut={false} items={[
        ...commands,
        ...matches.map(item => ({ id: 'file:' + item.path, label: item.path, group: t('searchFiles'), onSelect: item.open })),
        ...(open ? settings() : []).map(item => ({ ...item, id: 'setting:' + item.id, group: t('searchSettings') })),
      ]} labels={{
        placeholder: t('searchPrompt'), dialog: label, list: label, results: t('shelf'),
        empty: t(failed ? 'searchUnavailable' : phase === 'pending' ? 'shelfLoading' : 'searchNoMatch'),
        navigate: t('searchNavigate'), select: t('searchSelect'), dismiss: t('searchClose'), close: t('searchClose'),
      }} />
  </>
}
