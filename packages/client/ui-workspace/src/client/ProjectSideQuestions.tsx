/** Optional question drawer for one project primary. The main composer and scroll element stay mounted. */
import { useEffect, useRef, useState } from 'react'
import type { ProjectSideRequest, ProjectSideResult } from '@deepseek-ai/dsh-api-session-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale, PropsRuntime, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import {
  BeUiPromptActionIcon, BeUiPromptInput, Button, IconCloseOutlineRegular, IconQuestionOutlineRegular, Modal, Textarea, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import css from './ProjectSideQuestions.module.css'

type Action = ProjectSideRequest['action']
type Thread = Extract<ProjectSideResult, { kind: 'ready' }>['threads'][number]
type Problem = Exclude<ProjectSideResult['kind'], 'ready'>
type Call = (request: ProjectSideRequest, signal: AbortSignal) => Promise<ProjectSideResult>
type Copy = PropsLocale<'projectGraph'>

/**
 * Keep thread state scoped to the current primary, including an outstanding read when the view changes.
 * @param props - Session slot, Workspace membership and optional owner transport.
 * @returns A question launcher in the project's main composer when membership is known.
 */
export function ProjectSideQuestions({ sessionId, useWorkspaces, request, t }: PropsRuntime<'conversation.input.right'> & Copy & {
  useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
  request: Call
}) {
  const workspaceId = useWorkspaces(state => state.items.find(item => item.sideQuestionSessionId === sessionId)?.workspaceId)
  if (!workspaceId) return null
  return <SidePanel key={JSON.stringify([workspaceId, sessionId])} workspaceId={workspaceId} sessionId={sessionId}
    request={request} t={t} />
}

function SidePanel({ workspaceId, sessionId, request, t }: Copy & Pick<ProjectSideRequest, 'workspaceId' | 'sessionId'> & { request: Call }) {
  const [open, setOpen] = useState(false)
  const [threads, setThreads] = useState<readonly Thread[]>([])
  const [selected, setSelected] = useState<Thread['id']>()
  const [drafts, setDrafts] = useState<ReadonlyMap<Thread['id'], string>>(new Map())
  const [busy, setBusy] = useState<Action['kind']>()
  const [issue, setIssue] = useState<Problem>()
  const [remove, setRemove] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  const shown = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const current = threads.find(item => item.id === selected) ?? threads[0]
  const preview = current?.preview
  const unread = threads.filter(item => item.messages.some(message => message.role === 'assistant' && message.seq > item.seen)).length
  const draft = current ? drafts.get(current.id) ?? '' : ''
  const answering = busy === 'ask' || current?.state === 'answering'
  useEffect(() => () => { active.current?.abort() }, [])

  const execute = async (action: Action, select = current?.id, initialize = false) => {
    if (active.current && action.kind !== 'stop') return
    active.current?.abort()
    const control = new AbortController()
    const { signal } = control
    active.current = control
    setBusy(action.kind)
    setIssue(undefined)
    const send = (action: Action) => request({ workspaceId, sessionId, action }, signal)
    try {
      let result = await send(action)
      if (signal.aborted) return
      if (initialize && shown.current && result.kind === 'ready' && !result.threads.length) {
        result = await send({ kind: 'create' })
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- The signal can abort across the awaited request.
      if (signal.aborted) return
      if (result.kind !== 'ready') {
        if (result.kind === 'denied' || result.kind === 'unavailable') setThreads([])
        setIssue(result.kind)
        return
      }
      const rows = result.threads
      const next = (action.kind !== 'create' && rows.find(row => row.id === select)) || rows[0]
      setThreads(rows)
      setSelected(next?.id)
      if (action.kind === 'ask' || action.kind === 'delete' || action.kind === 'stop') {
        setDrafts((old) => {
          const copy = new Map(old)
          copy.delete(action.threadId)
          return copy
        })
      }
      if (shown.current && next && next.seen < next.messages.length) {
        const read = await send({ kind: 'seen', threadId: next.id, seq: next.messages.length })
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- The signal can abort across the awaited request.
        if (signal.aborted) return
        if (read.kind !== 'ready') {
          setIssue(read.kind)
          return
        }
        setThreads(read.threads)
      }
    } catch {
      if (!signal.aborted) setIssue(action.kind === 'list' ? 'unavailable' : 'unknown')
    } finally {
      if (active.current === control) {
        active.current = undefined
        setBusy(undefined)
        if (action.kind === 'ask' || action.kind === 'create') editor.current?.focus({ preventScroll: true })
      }
    }
  }

  const close = () => {
    shown.current = false
    setRemove(false)
    setOpen(false)
  }
  const openDrawer = () => {
    shown.current = true
    setOpen(true)
    void execute({ kind: 'list' }, current?.id, true)
  }
  const sendQuestion = () => {
    if (current && !busy && !answering && draft.trim()) {
      void execute({ kind: 'ask', threadId: current.id, question: draft, after: current.messages.length })
    }
  }
  const cancel = () => {
    if (current && preview && !busy) void execute({ kind: 'cancel', threadId: current.id, previewId: preview.id })
  }
  return <>
    <Tooltip label={t('sideOpen')} side="top">
      <button type="button" className={css.trigger} data-side-questions="" aria-haspopup="dialog"
        aria-label={t('sideTitle')} aria-expanded={open} onClick={openDrawer}>
        <IconQuestionOutlineRegular size={18} aria-hidden="true" />
        {unread > 0 && <span className={css.unread} aria-label={t('sideUnseen')}>{unread}</span>}
      </button>
    </Tooltip>
    <Modal open={open} headless title={t('sideTitle')} className={css.drawer ?? ''} onClose={close}
      backdropBlur={false} backdropDim={false}>
      <header className={css.header}>
        <h2>{t('sideTitle')}</h2>
        <Button size="sm" variant="outline" disabled={!!busy || answering} onClick={() => { void execute({ kind: 'create' }) }}>{t('sideNew')}</Button>
        <Button size="sm" aria-label={t('sideClose')} onClick={close}><IconCloseOutlineRegular size={16} aria-hidden="true" /></Button>
      </header>
      {issue && <div role="alert" className={css.problem}>
        <span>{t(`side.${issue}`)}</span>
        <Button size="sm" variant="outline" disabled={!!busy} onClick={() => { void execute({ kind: 'list' }) }}>{t('sideRefresh')}</Button>
      </div>}
      {!current && <p className={css.placeholder} role="status">{busy ? t('sideWait') : t('sideEmpty')}</p>}
      {current && <>
        <div className={css.snapshot}>
          <select aria-label={t('sideHistory')} value={current.id} disabled={!!busy || answering} onChange={(event) => {
            const choice = threads.find(item => item.id === event.target.value)
            if (choice) void execute({ kind: 'list' }, choice.id)
          }}>
            {threads.map(row => <option key={row.id} value={row.id}>
              {row.title} · {row.version}{row.state === 'archived' ? ' · ' + t('sideArchived') : ''}
            </option>)}
          </select>
          <div className={css.meta}>
            <span>{t('sideScope')}</span>
            <time dateTime={new Date(current.createdAt).toISOString()}>{new Date(current.createdAt).toLocaleString()}</time>
          </div>
          <div className={css.actions}>
            {current.state !== 'archived' && <Button size="sm" disabled={!!busy || answering || !!preview}
              onClick={() => { void execute({ kind: 'archive', threadId: current.id }) }}>{t('sideArchive')}</Button>}
            <Button size="sm" disabled={!!busy || answering} onClick={() => { setRemove(true) }}>{t('sideDelete')}</Button>
          </div>
        </div>
        <div className={css.messages} ref={scroll} key={current.id} role="log" tabIndex={0} aria-label={t('sideTitle')}>
          <p className={css.description}>{t('sidePrivacy')}</p>
          {current.messages.map(message => <article key={message.seq} className={css.message}
            ref={(node) => {
              if (node && message.seq === current.messages.length && scroll.current && message.seq > current.seen) {
                scroll.current.scrollTop = scroll.current.scrollHeight
              }
            }}>
            <div className={css.meta}>
              <strong>{t(message.role === 'user' ? 'sideYou' : 'sideAssistant')}</strong>
              {message.role === 'assistant' && <span>{current.version}</span>}
            </div>
            {message.content && <p>{message.content}</p>}
            {message.outcome && message.outcome !== 'answer' && <p role="status">{t(`side.${message.outcome}`)}</p>}
            {message.stale && <p className={css.muted}>{t('sideStale')}</p>}
            {message.steps !== undefined && message.inputTokens !== undefined && message.outputTokens !== undefined &&
              <p className={css.muted}>{t('sideUsage', { steps: message.steps, input: message.inputTokens, output: message.outputTokens })}</p>}
            {message.promotedAt !== undefined ? <small>{t('sidePromoted')}</small>
              : message.content && current.state === 'idle' && <Button variant="ghost" size="sm" disabled={!!busy || !!preview}
                onClick={() => { void execute({ kind: 'preview', threadId: current.id, seq: message.seq }) }}>{t('sidePromote')}</Button>}
          </article>)}
          {answering && <p role="status">{t('sideSending')}</p>}
        </div>
        {preview?.state === 'uncertain' && <div role="alert" className={css.problem}>{t('sidePending')}</div>}
        {current.state === 'archived' ? <p className={css.placeholder}>{t('sideArchived')}</p> : <div className={css.bottom}>
          <BeUiPromptInput className={css.prompt}>
            <Textarea className={css.field} aria-label={t('sideAsk')} rows={2} maxLength={2048} placeholder={t('sideHint')} value={draft}
              readOnly={answering || !!preview} ref={editor}
              onChange={(event) => {
                const text = event.target.value
                setDrafts(old => new Map(old).set(current.id, text))
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  sendQuestion()
                }
              }} />
            <Button variant="primary" className={css.submit} aria-label={t(answering ? 'sideStop' : 'sideSend')}
              disabled={answering ? busy === 'stop' : !!busy || !!preview || !draft.trim()}
              onClick={() => { if (answering) void execute({ kind: 'stop', threadId: current.id })
              else sendQuestion() }}>
              <BeUiPromptActionIcon loading={answering} />
            </Button>
          </BeUiPromptInput>
        </div>}
      </>}
    </Modal>
    {open && current && preview?.state === 'pending' &&
      <Modal open title={t('sideConfirmTitle')} closeLabel={t('sideClose')} onClose={cancel}
        footer={<>
          <Button disabled={!!busy} onClick={cancel}>{t('sideCancel')}</Button>
          <Button variant="primary" disabled={!!busy} onClick={() => {
            void execute({ kind: 'confirm', threadId: current.id, previewId: preview.id })
          }}>{t('sideConfirm')}</Button>
        </>}>
        <div className={css.preview}>
          <span>{t('sidePreview')}</span>
          <strong>{current.version}</strong>
          <blockquote>{preview.note}</blockquote>
        </div>
      </Modal>}
    {open && current && remove &&
      <Modal open title={t('sideDeleteTitle')} closeLabel={t('sideClose')} onClose={() => { setRemove(false) }}
        footer={<>
          <Button onClick={() => { setRemove(false) }}>{t('sideCancel')}</Button>
          <Button variant="primary" disabled={!!busy} onClick={() => {
            setRemove(false)
            void execute({ kind: 'delete', threadId: current.id })
          }}>{t('sideDelete')}</Button>
        </>}>{t('sideDeleteDetail')}</Modal>}
  </>
}
