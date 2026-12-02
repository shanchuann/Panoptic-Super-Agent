/** Search registered Workspaces through the same project selection action as the bookshelf. */
import { useState } from 'react'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { CommandPalette, CommandPaletteTrigger } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

type Props = PropsRuntime<'sidebar.project.search'> & PropsLocale<'projectGraph'> & {
  openProject: (id: WorkspaceId) => void
}

/**
 * @param props - authorized workspace catalog, sidebar width and project navigator.
 * @returns project search launcher and keyboard-navigable results.
 */
export function ProjectSearch({ t, wide, useWorkspaces, openProject }: Props) {
  const [open, setOpen] = useState(false)
  const { items, phase } = useWorkspaces(snapshot => snapshot)
  const label = t('searchProjects')
  const commands = items.map(item => ({
    id: item.workspaceId,
    label: workspaceDisplayTitle(item.title, t('shelfDefault')),
    keywords: [item.path],
    onSelect: () => { openProject(item.workspaceId) },
  }))
  return <>
    <CommandPaletteTrigger label={label} wide={wide} open={open} onClick={() => { setOpen(true) }} />
    <CommandPalette open={open} onOpenChange={setOpen} shortcut={false} items={commands} labels={{
      placeholder: label, dialog: label, list: t('shelf'), results: t('shelf'),
      empty: t(phase === 'pending' ? 'shelfLoading' : 'searchNoMatch'),
      navigate: t('searchNavigate'), select: t('searchSelect'), dismiss: t('searchClose'), close: t('searchClose'),
    }} />
  </>
}
