/** Owner controls beside the workbench projections. */
import { ProjectSelect } from './ProjectSelect.tsx'
import { useEffect, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import type { ProjectTeamCommand, ProjectTeamCommandResult, WorkspaceProjectGraph, WorkspaceProjectGraphTask } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { Button, Input, Modal, RiskConfirmation, Textarea } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkbenchMember } from './project-workbench.ts'
import css from './ProjectWorkbench.module.css'

type Create = Extract<ProjectTeamCommand, { kind: 'create-member' }>
type CommandError = 'workbenchCommandFailed' | 'workbenchCommandRejected' | 'workbenchCommandNameTaken'
  | 'roomBusy' | 'workbenchCommandLimits' | 'workbenchAssignmentPending' | 'workbenchAssignmentMessagePending'

type Parent = Pick<WorkspaceProjectGraphTask, 'title'> & { id: NonNullable<WorkspaceProjectGraphTask['id']> }

/**
 * @param props - Live roster, available parent tasks, and the authenticated Host command.
 * @returns Workbench actions and the focused form for the selected action.
 */
export function ProjectTeamCommands({ execute, members, parents, room, showAssignment, defaultPermission, t }: {
  execute: (command: ProjectTeamCommand, signal: AbortSignal) => Promise<ProjectTeamCommandResult>
  members: readonly WorkbenchMember[]
  parents: readonly Parent[]
  room?: WorkspaceProjectGraph['room']
  showAssignment: boolean
  defaultPermission: Create['preset']
} & PropsLocale<'projectGraph'>) {
  const [action, setAction] = useState<'create-member' | 'invite-member' | 'remove-member' | 'assign-task'>()
  const [commandError, setCommandError] = useState<CommandError>()
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [taskTitle, setTaskTitle] = useState('')
  const [taskDescription, setTaskDescription] = useState('')
  const [taskAcceptance, setTaskAcceptance] = useState('')
  const [pending, setPending] = useState(false)
  const [confirmation, setConfirmation] = useState<Create>()
  const [acknowledged, setAcknowledged] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => active.current?.abort(), [])
  const teammates = members.flatMap(({ name, phase, session }) => phase !== 'failed' && phase !== 'provisioning'
    && typeof session === 'object' ? [{ name, id: session.childSessionId }] : [])
  const dismiss = (): void => { if (active.current === undefined) setAction(undefined) }
  const open = (value: NonNullable<typeof action>): void => {
    setCommandError(undefined)
    setName('')
    setRole('')
    setTaskTitle('')
    setTaskDescription('')
    setTaskAcceptance('')
    setAction(value)
  }
  const submit = async (command: ProjectTeamCommand): Promise<void> => {
    if (active.current !== undefined) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setCommandError(undefined)
    try {
      const result = await execute(command, controller.signal)
      if (controller.signal.aborted) return
      if (result.kind === 'task-pending' || result.kind === 'task-assigned-message-pending') {
        setAction(undefined)
        setCommandError(result.kind === 'task-pending' ? 'workbenchAssignmentPending' : 'workbenchAssignmentMessagePending')
      } else if (result.kind === 'rejected') {
        setCommandError(result.reason === 'TEAM_MEMBER_BUSY' || result.reason === 'member-busy' ? 'roomBusy'
          : result.reason === 'TEAM_MEMBER_NAME_TAKEN' ? 'workbenchCommandNameTaken'
            : result.reason === 'TEAM_MEMBER_LIMIT' || result.reason === 'TEAM_TASK_LIMIT' ? 'workbenchCommandLimits'
              : 'workbenchCommandRejected')
      } else {
        setAction(undefined)
      }
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        console.warn('Project team command outcome could not be confirmed', error)
        setCommandError('workbenchCommandFailed')
      }
    } finally {
      active.current = undefined
      if (!controller.signal.aborted) setPending(false)
    }
  }
  const submitForm = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const field = (name: string): string => {
      const value = data.get(name)
      return typeof value === 'string' ? value.trim() : ''
    }
    if (action === 'invite-member') {
      void submit({ kind: action, name: field('name'), role: field('role') })
    } else if (action === 'remove-member') {
      const member = teammates.find(item => item.name === name)
      if (!member) setCommandError('workbenchCommandRejected')
      else void submit({ kind: action, memberId: member.id })
    } else if (action === 'create-member') {
      const command: Create = {
        kind: action, name: field('name'), role: field('role'),
        preset: field('preset') === 'danger-full-access' ? 'danger-full-access' : 'workspace-write', acknowledged: false,
      }
      if (command.preset === 'danger-full-access') {
        setAcknowledged(false)
        setConfirmation(command)
      } else void submit(command)
    } else if (action === 'assign-task') {
      const member = teammates.find(item => item.id === field('member'))
      const parent = parents.find(item => item.id === field('parent'))
      if (member === undefined || parent === undefined) {
        setCommandError('workbenchCommandRejected')
        return
      }
      const acceptance = field('acceptance')
      void submit({ kind: action, memberId: member.id, parentId: parent.id,
        title: field('title'), description: field('description'), ...(acceptance === '' ? {} : { acceptance }) })
    }
  }
  const title = action === 'remove-member' ? t('roomRemoveName', { name })
    : t(action === 'assign-task' ? 'workbenchAssignTask' : action === 'invite-member' ? 'roomInvite' : 'workbenchAddMember')
  return <>
    <div className={`${css.notice} ${css.roomRowActions}`}>
      <Button disabled={pending} onClick={() => { open('create-member') }}>{t('workbenchAddMember')}</Button>
      {room && <Button variant="outline" disabled={pending} onClick={() => { open('invite-member') }}>{t('roomInvite')}</Button>}
      {showAssignment && <Button variant="outline" disabled={pending || teammates.length === 0 || parents.length === 0}
        onClick={() => { open('assign-task') }}>{t('workbenchAssignTask')}</Button>}
    </div>
    {room && room.invites.map(invite => <div key={invite.position} className={css.row}>
      <strong>{invite.name}</strong><small>{invite.role}</small>
      <small>{t('roomInviteHint')}</small>
      <Button size="sm" disabled={pending} onClick={() => {
        void submit({ kind: 'accept-invite', leadId: room.leadId, position: invite.position })
      }}>{t('roomAccept')}</Button>
      <Button variant="outline" size="sm" disabled={pending} onClick={() => {
        void submit({ kind: 'revoke-invite', leadId: room.leadId, position: invite.position })
      }}>{t('roomRevoke')}</Button>
    </div>)}
    {room && teammates.length > 0 && <details className={css.manage}>
      <summary>{t('roomRemove')}</summary>
      {teammates.map(item => <Button key={item.id} size="sm" variant="outline"
        disabled={pending || members.some(member => member.id === item.id && member.phase === 'running')}
        onClick={() => { open('remove-member'); setName(item.name) }}>{t('roomRemoveName', { name: item.name })}</Button>)}
    </details>}
    {action === undefined && commandError !== undefined && <p className={css.notice} role="alert">{t(commandError)}</p>}
    <Modal open={action !== undefined} title={title} closeLabel={t('boardClose')} onClose={dismiss}>
      <form className={css.commandForm} onSubmit={submitForm}>
        {action === 'remove-member' ? <p>{t('roomRemoveHint')}</p> : action === 'create-member' || action === 'invite-member' ? <>
          <div className={css.notice}>{([
            ['writer', t('workbenchWriter')], ['editor', t('workbenchEditor')], ['translator', t('workbenchTranslator')],
            ['researcher', t('workbenchResearcher')], ['reviewer', t('workbenchReviewer')],
          ] as const).map(([key, label]) => <Button key={key} type="button" size="sm" variant="outline"
            onClick={() => { setName(key); setRole(label) }}>{label}</Button>)}</div>
          <label>{t('workbenchMemberName')}<Input name="name" value={name} onChange={(event) => { setName(event.target.value) }} required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" maxLength={64} /></label>
          <label>{t('workbenchRoleDescription')}<Textarea name="role" value={role} onChange={(event) => { setRole(event.target.value) }} required maxLength={200} /></label>
          {action === 'invite-member' ? <small>{t('roomInviteHint')}</small> : <ProjectSelect name="preset" label={t('workbenchPermissionPreset')} initial={defaultPermission} options={[
            { value: 'workspace-write', label: t('workbenchWorkspaceWrite') },
            { value: 'danger-full-access', label: t('workbenchFullAccess') },
          ]} />}
        </> : <>
          <div className={css.notice}>
            <span>{t('workbenchTaskTemplates')}</span>
            {(['review', 'report', 'verify'] as const).map(key => <Button key={key} type="button" size="sm" variant="outline"
              onClick={() => {
                setTaskTitle(t(`workbenchTemplate.${key}.title`))
                setTaskDescription(t(`workbenchTemplate.${key}.description`))
                setTaskAcceptance(t(`workbenchTemplate.${key}.acceptance`))
              }}>{t(`workbenchTemplate.${key}.title`)}</Button>)}
          </div>
          <ProjectSelect name="parent" label={t('workbenchParentTask')} options={parents.map(parent => ({ value: parent.id, label: parent.title }))} />
          <ProjectSelect name="member" label={t('workbenchAssignee')} options={teammates.map(item => ({ value: item.id, label: item.name }))} />
          <label>{t('workbenchTaskTitle')}<Input name="title" value={taskTitle} onChange={(event) => { setTaskTitle(event.target.value) }} required maxLength={200} /></label>
          <label>{t('workbenchTaskDescription')}<Textarea name="description" value={taskDescription} onChange={(event) => { setTaskDescription(event.target.value) }} required maxLength={16_384} /></label>
          <label>{t('workbenchTaskAcceptance')}<Input name="acceptance" value={taskAcceptance} onChange={(event) => { setTaskAcceptance(event.target.value) }} maxLength={600} /></label>
        </>}
        {commandError !== undefined && <p role="alert" className={css.notice}>{t(commandError)}</p>}
        {action === 'remove-member' && <Button type="button" variant="outline" onClick={dismiss}>{t('accountCancel')}</Button>}
        <Button type="submit" disabled={pending}>{pending ? t('workbenchCommandPending') : title}</Button>
      </form>
    </Modal>
    {confirmation !== undefined && <RiskConfirmation open
      title={t('workbenchConfirmFullAccess')} description={t('workbenchFullAccessRisk')}
      acknowledgeLabel={t('workbenchRiskAcknowledged')} cancelLabel={t('accountCancel')} closeLabel={t('boardClose')}
      confirmLabel={t('workbenchEnableFullAccess')} acknowledged={acknowledged} onAcknowledgedChange={setAcknowledged}
      onCancel={() => { setConfirmation(undefined) }} onConfirm={() => {
        setConfirmation(undefined)
        if (acknowledged) void submit({ ...confirmation, acknowledged })
      }} />}
  </>
}
