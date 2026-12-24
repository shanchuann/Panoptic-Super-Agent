/** Search and reply controls for the authorized room timeline. */
import { useEffect, useId, useRef, useState } from 'react'
import type { WorkspaceProjectGraph, ProjectTeamCommand, ProjectTeamCommandResult } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, Input, Modal, Textarea, UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives'
import { ProjectSelect } from './ProjectSelect.tsx'
import type { WorkbenchProjection } from './project-workbench.ts'
import css from './ProjectWorkbench.module.css'

type Room = NonNullable<WorkspaceProjectGraph['room']>
type Message = WorkbenchProjection['teamEvents'][number]
type Post = (command: ProjectTeamCommand, signal: AbortSignal) => Promise<ProjectTeamCommandResult>
const stamp = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
const dayOf = (at: number) => {
  const date = new Date(at)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

/**
 * Render delivered room messages, local replies and read controls.
 * @param props - The current room's bounded timeline and local owner capability, when available.
 * @returns Chat rows and a keyboard-accessible thread dialog.
 */
export function ProjectRoomMessages({ room, messages, roster, lead, ready, execute, t }: {
  room: Room | undefined
  messages: readonly Message[]
  roster: WorkbenchProjection['members']
  lead?: string
  ready: boolean
  execute?: Post
} & PropsLocale<'projectGraph'>) {
  const [filters, setFilters] = useState(false)
  const [author, setAuthor] = useState('')
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [thread, setThread] = useState<number>()
  const [text, setText] = useState('')
  const [mention, setMention] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const group = useId()
  useEffect(() => () => active.current?.abort(), [])
  const names = new Map(Object.entries(room?.formerNames ?? {}))
  for (const item of roster) names.set(item.id, item.name)
  const own = (row: Message) => row.title === 'project-owner' && row.from === lead
  const participants = roster.flatMap(item => typeof item.session === 'object'
    && (item.phase === 'idle' || item.phase === 'running')
    ? [{ value: item.session.childSessionId, label: item.name }] : [])
  const unread = (row: Message) => room !== undefined && !own(row) && row.seq > room.readThrough
  const count = messages.filter(unread).length
  const newest = messages.at(-1)
  const replies = new Map<number, Room['replies'][number][]>()
  for (const reply of room?.replies ?? []) {
    const list = replies.get(reply.seq) ?? []
    list.push(reply)
    replies.set(reply.seq, list)
  }
  const invalid = to !== '' && from > to
  const needle = query.trim().toLocaleLowerCase()
  const matches = (sender: string | undefined, content: string | undefined, at: number) =>
    (!author || sender === author) && (!needle || content?.toLocaleLowerCase().includes(needle))
    && (!from || dayOf(at) >= from) && (!to || dayOf(at) <= to)
  const visible = messages.filter(row => !filters || (!invalid && (matches(own(row) ? 'owner' : row.from, row.summary, row.at)
    || replies.get(row.seq)?.some(reply => matches('owner', reply.text, reply.at)))))
  const older = [...replies.entries()].filter(([seq, rows]) => !messages.some(row => row.seq === seq)
    && (!filters || rows.some(reply => matches('owner', reply.text, reply.at))))
  const original = messages.find(row => row.seq === thread)
  const chain = thread === undefined ? [] : replies.get(thread) ?? []
  const submit = async (command: ProjectTeamCommand) => {
    if (!ready || !execute || active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setError(false)
    try {
      const result = await execute(command, controller.signal)
      if (controller.signal.aborted) return
      if (result.kind === 'room-updated') {
        setText('')
        setMention('')
      } else setError(true)
    } catch (cause) {
      if (!controller.signal.aborted) {
        console.warn('Room action outcome unavailable', cause)
        setError(true)
      }
    } finally {
      active.current = undefined
      if (!controller.signal.aborted) setPending(false)
    }
  }
  const close = () => {
    if (pending) return
    setThread(undefined)
    setError(false)
    setText('')
    setMention('')
    trigger.current?.focus()
  }
  const openThread = (seq: number, button: HTMLButtonElement) => {
    trigger.current = button
    setError(false)
    setThread(seq)
  }
  const clear = () => {
    setAuthor('')
    setQuery('')
    setFrom('')
    setTo('')
  }
  const canEdit = ready && execute !== undefined && room !== undefined
  return <>
    {room && <div className={css.roomTools}>
      <span role="status">{t('roomUnread', { count })}</span>
      {count > 0 && newest && <Button size="sm" variant="outline" disabled={!canEdit || pending}
        onClick={() => { void submit({ kind: 'read-room', leadId: room.leadId, seq: newest.seq }) }}>{t('roomRead')}</Button>}
      <Button size="sm" variant="outline" aria-expanded={filters} aria-controls={group}
        onClick={() => { setFilters(!filters) }}>{t('roomSearch')}</Button>
    </div>}
    {filters && <div role="search" aria-label={t('roomSearch')} id={group} className={css.roomFilters}>
      <label>{t('roomSearchBody')}<Input type="search" value={query} onChange={(e) => { setQuery(e.target.value) }} /></label>
      <ProjectSelect label={t('roomFilterSender')} value={author} onChange={setAuthor} options={[
        { value: '', label: t('workbenchAll') }, { value: 'owner', label: t('workbenchYou') },
        ...[...names].map(([id, name]) => ({ value: id, label: id === lead ? t('workbenchLead') : name })),
      ]} />
      <label>{t('roomFrom')}<Input type="date" value={from} onChange={(e) => { setFrom(e.target.value) }} /></label>
      <label>{t('roomTo')}<Input type="date" value={to} onChange={(e) => { setTo(e.target.value) }} /></label>
      <Button variant="outline" onClick={clear}>{t('roomClear')}</Button>
      <span role="status">{invalid ? t('roomDateRange') : visible.length + older.length === 0
        ? t('roomNoMatches') : t('roomMatches', { count: visible.length + older.length })}</span>
    </div>}
    {thread === undefined && error && <p role="alert">{t('workbenchCommandFailed')}</p>}
    {messages.length === 0 && ready && !filters && <p className={css.empty}>{t('workbenchEmpty')}</p>}
    {older.length > 0 && <details className={css.earlier}>
      <summary>{t('roomOlder')}</summary>
      {older.map(([seq, rows]) => <Button key={seq} size="sm" variant="outline" onClick={(e) => { openThread(seq, e.currentTarget) }}>
        {rows[0]?.excerpt} · {t('roomReplies', { count: rows.length })}
      </Button>)}
    </details>}
    <ol className={css.messages}>{visible.map((item) => {
      const name = own(item) ? t('workbenchYou') : item.from === lead ? t('workbenchLead')
        : item.from === undefined ? item.title : names.get(item.from) ?? item.title
      const target = item.to === undefined ? undefined : names.get(item.to)
      const total = replies.get(item.seq)?.length ?? 0
      return <li key={item.id} className={css.message} data-own={own(item) || undefined} data-room-message={item.seq}>
        <span className={css.avatar} aria-hidden="true">{Array.from(name)[0]?.toLocaleUpperCase()}</span>
        <div className={css.messageMain}>
          <div className={css.messageMeta}>
            <strong>{name}</strong>
            {target !== undefined && <span>{t('workbenchTo', { name: item.to === lead ? t('workbenchLead') : target })}</span>}
            <time dateTime={new Date(item.at).toISOString()}>{stamp(item.at)}</time>
            {unread(item) && <strong>{t('roomNew')}</strong>}
          </div>
          {own(item) ? <UserMessageBubble className={css.messageText}>{item.summary}</UserMessageBubble>
            : <div className={css.messageText}>{item.summary}</div>}
          {room && <button type="button" className={css.replyLink} aria-haspopup="dialog"
            onClick={(event) => { openThread(item.seq, event.currentTarget) }}>
            {total ? t('roomReplies', { count: total }) : t('roomReply')}
          </button>}
        </div>
      </li>
    })}</ol>
    {room && thread !== undefined && <Modal open title={t('roomThread')} closeLabel={t('boardClose')} onClose={close}>
      <div className={css.thread}>
        <blockquote>{original?.summary ?? chain[0]?.excerpt}</blockquote>
        <ol>{chain.map(reply => <li key={reply.position}>
          <div className={css.messageMeta}><strong>{t('workbenchYou')}</strong>
            {reply.mention && <span>@{reply.mention}</span>}<time dateTime={new Date(reply.at).toISOString()}>{stamp(reply.at)}</time>
          </div>
          <div className={css.messageText}>{reply.text}</div>
        </li>)}</ol>
        {original && canEdit ? <form className={css.commandForm} onSubmit={(e) => {
          e.preventDefault()
          const member = participants.find(item => item.value === mention)
          if (!text.trim() || (mention && !member)) return
          void submit({ kind: 'reply-message', leadId: room.leadId, seq: thread, text,
            ...(member && { memberId: member.value }) })
        }}>
          <label>{t('roomReply')}<Textarea rows={3} required maxLength={600} value={text} disabled={pending}
            onChange={(e) => { setText(e.target.value) }} /></label>
          <ProjectSelect label={t('roomMention')} value={mention} onChange={setMention}
            options={[{ value: '', label: t('roomNone') }, ...participants]} />
          <small>{t('roomReplyHint')}</small>
          <Button type="submit" disabled={pending || !text.trim() || !!mention && !participants.some(item => item.value === mention)}>
            {pending ? t('workbenchCommandPending') : t('roomSend')}
          </Button>
        </form> : <p>{t(original ? 'roomReadOnly' : 'roomExpired')}</p>}
        {error && <p role="alert">{t('workbenchCommandFailed')}</p>}
        <Button variant="outline" disabled={pending} onClick={close}>{t('roomJump')}</Button>
      </div>
    </Modal>}
  </>
}
