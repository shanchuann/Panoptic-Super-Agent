/** Share project artifact versions into the collaboration room. */
import { useEffect, useRef, useState } from 'react'
import type { ProjectTeamCommand, ProjectTeamCommandResult, WorkspaceProjectGraph } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './ProjectWorkbench.module.css'

type Room = NonNullable<WorkspaceProjectGraph['room']>
type SharedFile = Room['sharedFiles'][number]
type Artifact = NonNullable<WorkspaceProjectGraph['artifacts']>[number]
type Post = (command: ProjectTeamCommand, signal: AbortSignal) => Promise<ProjectTeamCommandResult>

/**
 * Render pinned artifact versions shared into this room and owner controls that add or remove them.
 * @param props - Shared entries, project artifact versions, authenticated room command and localized copy.
 * @returns A list of shared project files with a share picker when the owner can act in this room.
 */
export function ProjectRoomFiles({ files, artifacts, execute, t }: {
  files: readonly SharedFile[]
  artifacts: readonly Artifact[]
  execute?: Post
} & PropsLocale<'projectGraph'>) {
  const [selected, setSelected] = useState('')
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { active.current?.abort() }, [])
  const available = artifacts.filter(artifact => !files.some(file => file.artifactId === artifact.id))
    .toSorted((left, right) => left.path.localeCompare(right.path) || left.version - right.version)
  const choice = available.some(artifact => artifact.id === selected) ? selected : available[0]?.id ?? ''
  const run = async (command: ProjectTeamCommand, onDone?: () => void): Promise<void> => {
    if (active.current !== undefined || execute === undefined) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setFailed(false)
    try {
      const result = await execute(command, controller.signal)
      if (controller.signal.aborted) return
      if (result.kind === 'rejected') setFailed(true)
      else onDone?.()
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        console.warn('Room file command outcome could not be confirmed', error)
        setFailed(true)
      }
    } finally {
      active.current = undefined
      if (!controller.signal.aborted) setPending(false)
    }
  }
  return <section className={css.roomFiles} aria-label={t('roomFiles')}>
    <h2>{t('roomFiles')}</h2>
    <p className={css.notice}>{t('roomFilesHint')}</p>
    {files.length === 0
      ? <p className={css.notice}>{t('roomFilesEmpty')}</p>
      : <ul className={css.roomFileList}>{files.map(file => <li key={file.artifactId} className={css.roomFileRow}>
        <div><strong>{file.path}</strong><small>{t('boardVersion', { version: file.version })} · {t(`artifactStatus.${file.status}`)}</small></div>
        {execute !== undefined && <Button size="sm" variant="outline" disabled={pending}
          aria-label={t('roomUnshareFile', { path: file.path, version: file.version })}
          onClick={() => { void run({ kind: 'unshare-file', artifactId: file.artifactId }) }}>{t('roomUnshare')}</Button>}
      </li>)}</ul>}
    {execute !== undefined && available.length > 0 && <div className={css.roomFileShare}>
      <label>{t('roomShareFile')}<select className={css.roomFileSelect} value={choice} disabled={pending}
        onChange={(event) => { setSelected(event.target.value) }}>
        {available.map(artifact => <option key={artifact.id} value={artifact.id}>
          {t('roomFileOption', { path: artifact.path, version: artifact.version })}
        </option>)}
      </select></label>
      <Button size="sm" disabled={pending || choice === ''} onClick={() => {
        const artifact = available.find(item => item.id === choice)
        if (artifact !== undefined) void run({ kind: 'share-file', artifactId: artifact.id }, () => { setSelected('') })
      }}>{pending ? t('roomFilesWorking') : t('roomShareFileButton')}</Button>
    </div>}
    {failed && <p className={css.notice} role="alert">{t('roomFilesFailed')}</p>}
  </section>
}
