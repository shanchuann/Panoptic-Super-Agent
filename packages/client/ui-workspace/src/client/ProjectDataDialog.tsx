/** File selection, confirmation and receipt checks stay local to the open project shelf. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { ProjectHistoryView, ProjectTransferIssue } from '@deepseek-ai/dsh-api-session-controller/types'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ProjectDataActions } from './project-data.ts'
import { ProjectHistoryRecords } from './ProjectHistoryRecords.tsx'
import { ProjectMemoryPanel } from './ProjectMemoryPanel.tsx'
import { ProjectUsagePanel } from './ProjectUsagePanel.tsx'
import css from './ProjectDataDialog.module.css'

type Localized = PropsLocale<'projectGraph'>
type Props = Localized & {
  active: WorkspaceId | undefined
  items: WorkspaceSnapshot['items']
  actions: ProjectDataActions
  ready: boolean
  allowed: boolean
  canChoose: boolean
  viewUsage: boolean
  viewMemory: boolean
  editMemory: boolean
  select: (id: WorkspaceId) => void
  close: () => void
}

type Issue = ProjectTransferIssue['kind']
type Confirmation = { id: WorkspaceId; sha256: string; action: 'import' | 'remove' }
type Preview = { file: ProjectHistoryView; text: string }
type Message = 'dataRestored' | 'dataRemoved' | 'dataUnchanged' | 'dataConfirmed'

const errors = {
  busy: 'dataPending', changed: 'dataChanged', denied: 'dataDenied', invalid: 'dataInvalid', unavailable: 'dataUnavailable',
  occupied: 'dataOccupied', sensitive: 'dataSensitive', 'too-large': 'dataTooLarge', unknown: 'dataUnknown',
} as const satisfies Record<Issue, string>

function HistoryDetails({ t, file }: Localized & { file: ProjectHistoryView }) {
  return <section className={css.details}>
    <h3>{t('dataFrom', { name: file.name })}</h3>
    {file.goal && <p>{file.goal}</p>}
    <p>{t('dataCounts', { ...file.counts })}</p>
    <p>{t('dataTotals', { versions: file.versions.length, memories: file.memories.length })}</p>
    <details>
      <summary>{t('dataDigest')}</summary>
      <code>{file.sha256}</code>
    </details>
    {file.versions.map(item => <details key={item.path + ':' + String(item.version)}>
      <summary>{item.path} · {t('boardVersion', { version: item.version })}</summary>
      <p>{t('dataReference', { session: item.sessionId, seq: item.seq })}</p>
      <p>{t(`artifactStatus.${item.status}`)} · {t('dataBytes', { bytes: item.bytes })}</p>
      <p>{t('historyRun', { id: item.runId })}</p>
      <code>{item.sha256}</code>
      <pre tabIndex={0} aria-label={t('boardVersion', { version: item.version })}>{item.text}</pre>
    </details>)}
    <ProjectHistoryRecords key={file.sha256} t={t} file={file} />
  </section>
}

/**
 * Inspect trusted PCS files, save a read-only copy once, and query uncertain outcomes without resubmitting.
 * @param props - Local owner, selected workspace and bound file actions.
 * @returns The shelf modal, hidden while the existing directory picker owns focus.
 */
export function ProjectDataDialog({
  t, active, items, actions, ready, allowed, canChoose, select, close, viewMemory, editMemory, viewUsage,
}: Props) {
  const operation = useRef<AbortController | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  const focus = useRef(active)
  const [workspace, setWorkspace] = useState(active)
  const [unclaimed, setUnclaimed] = useState(false)
  const [review, setReview] = useState<{ id: string; action: 'import' | 'remove' }>()
  const [copy, setCopy] = useState<ProjectHistoryView>()
  const [preview, setPreview] = useState<Preview>()
  const [destination, setDestination] = useState<WorkspaceId>()
  const [uncertain, setUncertain] = useState<Confirmation>()
  const [removing, setRemoving] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [panel, setPanel] = useState<'memory' | 'usage'>()
  const triggers = useRef<HTMLDivElement>(null)
  const restoreTrigger = useRef<typeof panel>(undefined)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message>()
  const [issue, setIssue] = useState<Issue>()
  const target = items.find(item => item.workspaceId === destination)
  const current = items.find(item => item.workspaceId === workspace)
  const available = ready && allowed
  const run = useCallback(async (task: (signal: AbortSignal) => Promise<void>, change?: Confirmation) => {
    if (!available || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setMessage(undefined)
    setIssue(undefined)
    if (change) setUncertain(change)
    try {
      await task(controller.signal)
    } catch (_error) {
      // Transport errors are intentionally content-free. A lost receipt leaves only the read action enabled.
      if (!controller.signal.aborted) setIssue(change ? 'unknown' : 'unavailable')
    } finally {
      if (operation.current === controller) {
        operation.current = undefined
        setBusy(false)
        setChoosing(false)
      }
    }
  }, [available])

  const read = useCallback(async (id: WorkspaceId, signal: AbortSignal, receipt?: Confirmation) => {
    const result = await actions.read(id, signal)
    signal.throwIfAborted()
    if (result.kind !== 'history' && result.kind !== 'empty') {
      setIssue(receipt && result.kind !== 'busy' ? 'unknown' : result.kind)
      return
    }
    if (result.kind === 'empty' && result.unclaimed) {
      setUnclaimed(true)
      setCopy(undefined)
      setReview(undefined)
      return
    }
    setUnclaimed(false)
    if (receipt && (result.kind === 'history' ? result.sha256 !== receipt.sha256 : receipt.action === 'import')) {
      setIssue('changed')
      return
    }
    setReview(result.receipt)
    setCopy(result.kind === 'history' ? result : undefined)
    if (receipt) {
      setUncertain(undefined)
      setRemoving(false)
      setPreview(undefined)
      setDestination(undefined)
      focus.current = id
      setWorkspace(id)
      select(id)
      setMessage(receipt.action === 'import' ? 'dataRestored' : result.kind === 'empty' ? 'dataRemoved' : 'dataUnchanged')
    }
  }, [actions, select])

  useEffect(() => {
    const id = focus.current
    if (available && id) void run(signal => read(id, signal))
    if (!available) {
      setPanel(undefined)
      setUnclaimed(false)
      setReview(undefined)
      setMessage(undefined)
      setIssue(undefined)
      setCopy(undefined)
      setPreview(undefined)
      setDestination(undefined)
      setRemoving(false)
      setBusy(false)
      setChoosing(false)
    }
    return () => {
      operation.current?.abort()
      operation.current = undefined
    }
  }, [available, run, read])

  useEffect(() => {
    if (panel || !restoreTrigger.current) return
    triggers.current?.querySelector<HTMLButtonElement>('[data-panel="' + restoreTrigger.current + '"]')?.focus()
    restoreTrigger.current = undefined
  }, [panel])

  const returnToData = () => {
    restoreTrigger.current = panel
    setPanel(undefined)
  }

  const download = (id: WorkspaceId, history: boolean) => {
    void run(async (signal) => {
      const result = await actions.download(id, history, signal)
      signal.throwIfAborted()
      if (result.kind !== 'file') {
        setIssue(result.kind)
        return
      }
      const link = document.createElement('a')
      link.download = 'pcs-project-' + result.sha256.slice(0, 12) + '.json'
      link.href = URL.createObjectURL(new Blob([result.text], { type: 'application/json' }))
      try {
        link.click()
      } finally {
        URL.revokeObjectURL(link.href)
      }
    })
  }

  const inspect = (file: File) => {
    setPreview(undefined)
    setDestination(undefined)
    void run(async (signal) => {
      const { result, text } = await actions.preview(file, signal)
      signal.throwIfAborted()
      if (result.kind !== 'history') {
        setIssue(result.kind === 'empty' ? 'invalid' : result.kind)
        return
      }
      setPreview({ file: result, text })
    })
  }

  const choose = () => {
    setDestination(undefined)
    void run(async (signal) => {
      setChoosing(true)
      const selected = await actions.choose(signal)
      signal.throwIfAborted()
      setDestination(selected)
    })
  }

  const change = (receipt: Confirmation, text?: string) => {
    void run(async (signal) => {
      const { id, sha256 } = receipt
      select(id)
      const result = text === undefined
        ? await actions.remove(id, sha256, signal)
        : await actions.restore(id, text, sha256, signal)
      signal.throwIfAborted()
      if (result.kind === 'saved' || result.kind === 'removed' || result.kind === 'checked') {
        if (receipt.action === 'import' ? result.kind !== 'saved' || result.sha256 !== sha256 : result.kind !== 'removed') {
          setIssue('unknown')
          return
        }
        await read(id, signal, receipt)
      } else {
        if (result.kind !== 'unknown') setUncertain(undefined)
        setIssue(result.kind)
      }
    }, receipt)
  }

  return <Modal open={!choosing} title={t('dataTitle')} onClose={close} closeLabel={t('boardClose')}
    className={css.dialog ?? ''} contentClassName={css.content ?? ''}>
    <div className={css.body}>
      {!available ? <p role="alert">{t(ready ? 'dataDenied' : 'dataInterrupted')}</p>
        : panel === 'memory' && current && viewMemory ? <ProjectMemoryPanel key={current.workspaceId} t={t}
          workspaceId={current.workspaceId} name={current.title || t('shelfDefault')} actions={actions} editable={editMemory}
          back={returnToData} /> : panel === 'usage' && current && viewUsage ? <ProjectUsagePanel key={current.workspaceId} t={t}
          workspaceId={current.workspaceId} name={current.title || t('shelfDefault')} actions={actions} back={returnToData} /> : <>
          {busy && <p role="status">{t('dataBusy')}</p>}
          {issue && <p role="alert">{t(errors[issue])}</p>}
          {message && <p role="status">{t(message)}</p>}
          {unclaimed && !busy && (!preview || uncertain) && <p role="status">{t(uncertain ? 'dataNoReceipt' : 'dataUnclaimed')}</p>}
          {review && current && !preview && !removing && !uncertain && <section className={css.review}>
            <p>{t(review.action === 'import' ? 'dataReviewImport' : 'dataReviewRemoval')}</p>
            <Button variant="outline" disabled={busy} onClick={() => {
              void run(async (signal) => {
                const result = await actions.confirm(current.workspaceId, review.id, signal)
                signal.throwIfAborted()
                if (result.kind === 'checked') {
                  setReview(undefined)
                  setMessage('dataConfirmed')
                } else {
                  setReview(undefined)
                  setIssue(result.kind === 'saved' || result.kind === 'removed' ? 'unknown' : result.kind)
                }
              })
            }}>{t('dataConfirmReceipt')}</Button>
          </section>}
          {uncertain ? !busy && <Button variant="primary" onClick={() => {
            void run(signal => read(uncertain.id, signal, uncertain))
          }}>{t(uncertain.action === 'import' ? 'dataCheck' : 'dataCheckRemoval')}</Button> : removing && copy && current
            ? <section className={css.group}>
              <h3>{t('dataRemove')}</h3>
              <p>{t('dataRemoveWarning')}</p>
              <div className={css.actions}>
                <Button variant="outline" disabled={busy} onClick={() => { setRemoving(false) }}>{t('accountCancel')}</Button>
                <Button variant="primary" disabled={busy} onClick={() => {
                  change({ id: current.workspaceId, sha256: copy.sha256, action: 'remove' })
                }}>{t('dataRemoveConfirm')}</Button>
              </div>
            </section>
            : <>
              {current && !preview && unclaimed && <Button variant="outline" disabled={busy} onClick={() => {
                void run(signal => read(current.workspaceId, signal))
              }}>{t('dataRead')}</Button>}
              {current && !preview && !unclaimed && <section className={css.group}>
                <h3>{current.title || t('shelfDefault')}</h3>
                {(viewMemory || viewUsage) && <div ref={triggers} className={css.actions}>
                  {viewMemory && <Button variant="outline" disabled={busy} data-panel="memory"
                    onClick={() => { setPanel('memory') }}>{t('memoryOpen')}</Button>}
                  {viewUsage && <Button variant="outline" disabled={busy} data-panel="usage"
                    onClick={() => { setPanel('usage') }}>{t('usageOpen')}</Button>}
                </div>}
                <p>{t('dataExportNote')}</p>
                <div className={css.actions}>
                  <Button variant="outline" disabled={busy} onClick={() => { download(current.workspaceId, false) }}>
                    {t('dataExport')}
                  </Button>
                  {issue && <Button variant="outline" disabled={busy} onClick={() => {
                    void run(signal => read(current.workspaceId, signal))
                  }}>{t('dataRead')}</Button>}
                </div>
              </section>}
              {current && copy && !preview && <section className={css.group}>
                <h3>{t('dataHistory')}</h3>
                <HistoryDetails file={copy} t={t} />
                <div className={css.actions}>
                  <Button variant="outline" disabled={busy} onClick={() => { download(current.workspaceId, true) }}>
                    {t('dataAgain')}
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => { setMessage(undefined); setRemoving(true) }}>
                    {t('dataRemove')}
                  </Button>
                </div>
              </section>}
              <section className={css.group}>
                <h3>{t('dataImport')}</h3>
                <p>{t('dataImportNote')}</p>
                <input hidden type="file" accept=".json,application/json" aria-label={t('dataFile')} ref={input} disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) inspect(file)
                  }} />
                <div className={css.actions}>
                  <Button variant="outline" disabled={busy} onClick={() => { input.current?.click() }}>{t('dataFile')}</Button>
                  {preview && <Button variant="outline" disabled={busy} onClick={() => {
                    setDestination(undefined)
                    setPreview(undefined)
                    setIssue(undefined)
                  }}>{t('accountCancel')}</Button>}
                </div>
              </section>
              {preview && <section className={css.group}>
                <h3>{t('dataPreview')}</h3>
                <HistoryDetails t={t} file={preview.file} />
                {target && <p>{t('dataPath', { path: target.path })}</p>}
                {!canChoose ? <p role="alert">{t('dataNoPicker')}</p> : <div className={css.actions}>
                  <Button variant={target ? 'outline' : 'primary'} disabled={busy} onClick={choose}>{t('dataTarget')}</Button>
                  {target && <Button variant="primary" disabled={busy} onClick={() => {
                    change({ id: target.workspaceId, sha256: preview.file.sha256, action: 'import' }, preview.text)
                  }}>{t('dataConfirm')}</Button>}
                </div>}
              </section>}
            </>}
        </>}
    </div>
  </Modal>
}
