/** Interactive projection of registered projects, ordered plans, and durable evidence. */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import type { ProjectTeamCommandResult, WorkspaceTeamCommandRequest, WorkspaceId, WorkspaceProjectGraph, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconWarningOutlineRegular, IconWorkspaceTreeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ProjectHistoryNode } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { HostObservable, InjectFace, PropsHooks, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type { graphZh } from './project-graph-locales.ts'
import { attachProjectRipple } from './project-ripple.ts'
import { GraphPond } from './graph-pond/GraphPond.tsx'
import { ProjectTimeline } from './ProjectTimeline.tsx'
import { ProjectBoard } from './ProjectBoard.tsx'
import { ProjectWorkbench } from './ProjectWorkbench.tsx'
import type { WorkbenchRead, WorkbenchSnapshot } from './project-workbench.ts'
import type { SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ReadArtifact, ReviewArtifact } from './ProjectTaskDetails.tsx'
import type { ProjectArtifactRequest, ProjectArtifactValue, ProjectReportRequest, ProjectReportResult,
  SessionWorkbenchPermissionRequest, SessionWorkbenchRecords, SessionWorkbenchWriteGrantRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import { ProjectInbox, type ProjectInboxCount } from './ProjectInbox.tsx'
import { buildProjectBoard } from './project-board.ts'
import { buildProjectInbox } from './project-inbox.ts'
import type { ProjectView, WorkbenchTab } from './stores.ts'
import css from './ProjectGraph.module.css'
import { ProjectToolbar } from './ProjectToolbar.tsx'
import { WorkspaceListStatus } from './ProjectShelf.tsx'
import toolbar from './ProjectToolbar.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Project graph labels and status messages. */
    projectGraph: keyof typeof graphZh
  }
}

type GraphFace = {
  hooks: {
    projectGraphSelection: HostObservable<WorkspaceId | undefined>
    projectCamera: HostObservable<GraphCamera>
    projectView: HostObservable<ProjectView | undefined>
    workbenchSnapshot: HostObservable<WorkbenchSnapshot>
  }
  updateCamera: UpdateCamera
  closeProjectView: () => void
  workbench: {
    execute?: (request: WorkspaceTeamCommandRequest, signal: AbortSignal) => Promise<ProjectTeamCommandResult>
    openHistory: (workspaceId: WorkspaceId) => void
    selectTab: (tab: WorkbenchTab) => void
    openSession: (session: SessionTarget, seq?: number) => void
    returnToLead?: (lead: NonNullable<PropsRuntime<'conversation.projectGraph'>['sessionId']>) => void
    retry: (workspaceId: WorkspaceId) => void
    readRecords?: (workspaceId: WorkspaceId, signal: AbortSignal, entering: boolean) => Promise<SessionWorkbenchRecords | null>
    setPermission?: (request: SessionWorkbenchPermissionRequest, signal: AbortSignal) => Promise<void>
    grantWrite?: (request: SessionWorkbenchWriteGrantRequest, signal: AbortSignal) => Promise<void>
  }
  openData?: (id: WorkspaceId) => void
  reviewArtifact?: (request: ProjectReportRequest, signal: AbortSignal) => Promise<ProjectReportResult>
  readArtifact?: (request: ProjectArtifactRequest, signal: AbortSignal) => Promise<ProjectArtifactValue>
  routerAction?: (request: import('@deepseek-ai/dsh-api-session-controller/types').RouterActionRequest) => Promise<boolean>
  publishInboxCount: (value: ProjectInboxCount) => void
  closeHistory: () => void
  openConversation: (id: WorkspaceId, seq?: number | null, node?: ProjectHistoryNode) => void
  retryList: () => void
  readGraph: (id: WorkspaceId, signal: AbortSignal) => Promise<WorkspaceProjectGraph | 'unavailable'>
}

type GraphProps = PropsLocale<'projectGraph'> & InjectFace<Omit<GraphFace, 'hooks'>>
  & PropsHooks<GraphFace['hooks']> & Pick<PropsRuntime<'conversation.projectGraph'>,
    'useRemoteAccess' | 'inputActions' | 'useInput' | 'usePanelInfo' | 'useSessionStatus' | 'sessionId'
    | 'transcript' | 'graphTranscript' | 'activity' | 'memberApproval'>
  & { useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot> }
type Translate = GraphProps['t']
type GraphNode = ProjectHistoryNode & {
  id: string
  x: number
  y: number
  checked?: boolean
  taskStatus?: NonNullable<WorkspaceProjectGraph['tasks'][number]['status']>
  evidenceCount?: number
  artifactCount?: number
}
type GraphEdge = { from: GraphNode; to: GraphNode; dependency?: boolean }
/** Camera shared with the sidebar zoom controls. Translation is in graph coordinates. */
export interface GraphCamera { readonly x: number; readonly y: number; readonly scale: number }

/** Neutral camera when opening a project or resetting the view. */
export const defaultGraphCamera: GraphCamera = { x: 0, y: 0, scale: 1 }
type UpdateCamera = (update: (camera: GraphCamera) => GraphCamera) => void
const minScale = 0.45
const maxScale = 2.4
const refreshMs = 1000

type GraphFailure = 'error' | 'offline' | 'unavailable'
type GraphProjection = {
  data: WorkspaceProjectGraph
  board: ReturnType<typeof buildProjectBoard>
  inbox: ReturnType<typeof buildProjectInbox>
}
type GraphView = { id: WorkspaceId; projection?: GraphProjection; failed?: GraphFailure }
const emptyBoard = buildProjectBoard(undefined, 0)
const emptyInbox = buildProjectInbox(undefined, emptyBoard, 0)

function zoomCamera(camera: GraphCamera, amount: number): GraphCamera {
  return { ...camera, scale: Math.min(maxScale, Math.max(minScale, camera.scale * amount)) }
}

type ZoomProps = PropsLocale<'projectGraph'> & Pick<PropsRuntime<'sidebar.settings.trailing'>, 'usePanelInfo'>
  & PropsHooks<Pick<GraphFace['hooks'], 'projectCamera' | 'projectView'>> & {
    updateCamera: UpdateCamera
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
  }

/**
 * Control the current graph from the sidebar settings row.
 * @param props - graph camera, navigation state, and labels.
 * @returns three zoom controls when the graph is visible.
 */
export function ProjectGraphZoom({ useProjectCamera, useProjectView, useWorkspaces, usePanelInfo, updateCamera, t }: ZoomProps) {
  const scale = useProjectCamera(camera => camera.scale)
  const visible = usePanelInfo(info => info.activePanelId === null && info.projectHistory === undefined)
  const view = useProjectView(value => value)
  const viewProjectExists = useWorkspaces(state => state.items.some(item => item.workspaceId === view?.workspaceId))
  if (!visible || (view !== undefined && view.kind !== 'graph' && viewProjectExists)) return null
  return (
    <div className={css.camera} role="group" aria-label={t('zoom')}>
      <button type="button" aria-label={t('zoomOut')} disabled={scale <= minScale} onClick={() => { updateCamera(camera => zoomCamera(camera, 1 / 1.2)) }}>−</button>
      <button type="button" aria-label={t('reset')} onClick={() => { updateCamera(() => defaultGraphCamera) }}>{Math.round(scale * 100)}%</button>
      <button type="button" aria-label={t('zoomIn')} disabled={scale >= maxScale} onClick={() => { updateCamera(camera => zoomCamera(camera, 1.2)) }}>+</button>
    </div>
  )
}

const rowHeight = 68
const hasRowLayout = (count: number) => count >= 8 && count <= 40

function ring(index: number, count: number, radius: number): Pick<GraphNode, 'x' | 'y'> {
  const angle = -Math.PI / 2 + index * Math.PI * 2 / Math.max(1, count)
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.8 }
}

function layout(
  project: WorkspaceView, state: WorkspaceProjectGraph | undefined, board: ReturnType<typeof buildProjectBoard>, t: Translate,
) {
  const center: GraphNode = { id: 'project', kind: 'project', label: project.title, x: 0, y: 0,
    ...(state?.goal === undefined ? {} : { detail: state.goal }),
    ...(state?.sourceSeq === undefined ? {} : { seq: state.sourceSeq }) }
  const records = state?.tasks.map(task => task.evidence ?? task.evidenceItems?.at(-1)) ?? []
  const tasks: GraphNode[] = (state?.tasks ?? []).map((task, index, list) => {
    const seq = records[index]?.seq ?? state?.sourceSeq
    const card = task.id === undefined ? undefined : board.byTask.get(task.id)
    return {
      id: `task:${index}`, kind: 'task', label: task.title, detail: task.acceptance, checked: records[index] !== undefined,
      ...(card === undefined ? {} : {
        taskStatus: card.task.status, evidenceCount: card.evidenceCount, artifactCount: card.artifacts.length,
      }),
      ...(seq === undefined ? {} : { seq }), ...ring(index, list.length, list.length > 7 ? 215 : 166),
    }
  })
  const additions: Omit<GraphNode, 'x' | 'y'>[] = [
    ...(state?.decisions ?? []).map((item, index) => ({ id: `decision:${index}`, kind: 'decision' as const,
      label: item.key, detail: item.value, seq: item.sourceSeq })),
    ...(state?.constraints ?? []).map((constraint, index) => ({ id: `constraint:${index}`, kind: 'constraint' as const,
      label: constraint, detail: constraint, ...(state?.sourceSeq === undefined ? {} : { seq: state.sourceSeq }) })),
    ...(state?.pending ?? []).map(item => ({ id: `pending:${item.id}`, kind: 'pending' as const, label: item.tool })),
  ]
  const satellites: GraphNode[] = additions.map((node, index) => ({
    ...node, ...ring(index + 0.4, additions.length, tasks.length === 0 ? 157 : 277),
  }))
  const evidenceNodes: GraphNode[] = []
  const edges: GraphEdge[] = [...tasks, ...satellites].map(to => ({ from: center, to }))
  tasks.forEach((task, index) => {
    const previous = tasks[index - 1]
    if (previous !== undefined) edges.push({ from: previous, to: task, dependency: true })
    const evidence = records[index]
    if (evidence === undefined) return
    const node: GraphNode = { id: `evidence:${index}`, kind: 'evidence', label: t('evidence'),
      x: task.x * 1.34 - task.y * 0.16, y: task.y * 1.34 + task.x * 0.16, seq: evidence.seq, tool: evidence.tool }
    evidenceNodes.push(node)
    edges.push({ from: task, to: node })
  })
  const nodes = [center, ...tasks, ...satellites, ...evidenceNodes]
  if (hasRowLayout(nodes.length)) {
    for (const [index, node] of nodes.entries()) {
      node.x = node.kind === 'project' ? 34 : node.kind === 'evidence' ? 78 : 54
      node.y = (index + 0.5) * rowHeight
    }
  }
  return { nodes, edges }
}

/** Keep the current goal and actionable tasks visible when a full orbit would overlap. */
function ProjectBranches({ root, nodes, onSelect, running, waiting, scale, t }: {
  root: GraphNode
  nodes: readonly GraphNode[]
  onSelect: ((node: GraphNode) => void) | undefined
  running: boolean
  waiting: boolean
  scale: number
  t: Translate
}) {
  const tasks = nodes.filter(node => node.kind === 'task')
  const done = tasks.filter(node => node.taskStatus === 'done')
  const queued = tasks.filter(node => node.taskStatus === 'backlog')
  const cancelled = tasks.filter(node => node.taskStatus === 'cancelled')
  const active = nodes.filter(node => node.kind === 'pending' || (node.kind === 'task'
    && node.taskStatus !== 'done' && node.taskStatus !== 'backlog' && node.taskStatus !== 'cancelled'))
  const records = nodes.filter(node => node.kind === 'decision' || node.kind === 'constraint' || node.kind === 'evidence')
  const progress = t('boardProgress', { done: done.length, total: tasks.length })
  const entry = (node: GraphNode) => {
    const status = node.kind === 'project' && waiting ? t('taskStatus.waiting_input')
      : node.kind === 'project' && running ? t('taskStatus.running')
        : node.taskStatus === undefined ? undefined : t(`taskStatus.${node.taskStatus}`)
    const title = node.kind === 'evidence' && node.seq !== undefined ? t('event', { seq: node.seq }) : node.label
    const label = [t(node.kind), title, status].filter(part => part !== undefined).join(' · ')
    return <button key={node.id} type="button" className={css.branch}
      data-graph-id={node.id} data-graph-node={node.kind} data-task-state={node.taskStatus} data-checked={node.checked}
      aria-label={label} title={node.detail ?? node.tool} disabled={onSelect === undefined} onClick={() => { onSelect?.(node) }}>
      <span className={css.branchShape} aria-hidden="true" />
      <span className={css.branchLabel}>
        <strong>{title}</strong>
        {node.kind === 'project' && node.detail && <span>{node.detail}</span>}
        {node.kind !== 'task' && node.kind !== 'project' && <span>{t(node.kind)}{node.tool === undefined ? '' : ' · ' + node.tool}</span>}
        {node.evidenceCount !== undefined && node.artifactCount !== undefined && (node.evidenceCount > 0 || node.artifactCount > 0)
          && <span>{t('graphCounts', { evidence: node.evidenceCount, artifacts: node.artifactCount })}</span>}
      </span>
      {status && <span className={css.branchStatus}>{status}</span>}
    </button>
  }
  const folded = (id: string, name: string, items: GraphNode[]) => items.length === 0 ? null : (
    <details key={id} className={css.fold}>
      <summary>{name} <span>{items.length}</span></summary>
      <div className={css.branchItems}>{items.map(entry)}</div>
    </details>
  )
  return <div className={css.branches} data-project-branches="">
    <div className={css.tree} style={{ zoom: scale }}>
      <div className={css.goal}>
        {entry(root)}
        {tasks.length > 0 && <div className={css.goalProgress}>
          <span>{progress}</span><progress value={done.length} max={tasks.length} aria-label={progress} />
        </div>}
      </div>
      <div className={css.trunk}>
        {active.length > 0 && <div className={css.branchItems}>{active.map(entry)}</div>}
        {folded('backlog', t('taskStatus.backlog'), queued)}
        {folded('done', t('taskStatus.done'), done)}
        {folded('cancelled', t('taskStatus.cancelled'), cancelled)}
        {folded('records', t('graphRecords'), records)}
      </div>
    </div>
  </div>
}

function Galaxy({ workspaceId, active, running, waiting, nodes, edges, camera, updateCamera, onSelect, t }: {
  workspaceId: WorkspaceId
  active: boolean
  running: boolean
  waiting: boolean
  nodes: readonly GraphNode[]
  edges: readonly GraphEdge[]
  camera: GraphCamera
  updateCamera: UpdateCamera
  onSelect: ((node: GraphNode) => void) | undefined
  t: Translate
}) {
  const [hover, setHover] = useState<{ id: string; x: number; y: number }>()
  const drag = useRef<{ x: number; y: number; camera: GraphCamera } | undefined>(undefined)
  const stage = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const previewId = useId()
  const gradient = useId()
  const rows = hasRowLayout(nodes.length)
  useEffect(() => {
    if (!rows && stage.current !== null && svg.current !== null && canvas.current !== null) {
      return attachProjectRipple(stage.current, svg.current, canvas.current)
    }
  }, [rows])
  const zoom = (amount: number): void => {
    setHover(undefined)
    updateCamera(c => zoomCamera(c, amount))
  }
  const preview = (id: string, anchor: SVGElement): void => {
    const bounds = (rows ? svg.current?.parentElement : canvas.current)?.getBoundingClientRect()
    if (bounds === undefined) return
    const node = anchor.getBoundingClientRect()
    const right = node.right - bounds.left + 10
    const left = node.left - bounds.left - 280
    setHover({ id, x: Math.max(14, right > bounds.width - 284 && left >= 14 ? left : Math.min(right, bounds.width - 284)),
      y: Math.max(12, Math.min(node.top - bounds.top, bounds.height - 260)) })
  }
  const onCanvasKey = (event: KeyboardEvent<SVGSVGElement>): void => {
    if (event.target !== event.currentTarget) return
    if (event.key === '+' || event.key === '=') zoom(1.2)
    else if (event.key === '-') zoom(1 / 1.2)
    else if (event.key === '0') updateCamera(() => defaultGraphCamera)
    else if (!rows && /^Arrow/u.test(event.key)) updateCamera(value => ({ ...value,
      x: value.x + (event.key === 'ArrowLeft' ? 24 : event.key === 'ArrowRight' ? -24 : 0),
      y: value.y + (event.key === 'ArrowUp' ? 24 : event.key === 'ArrowDown' ? -24 : 0),
    }))
    else return
    event.preventDefault()
  }
  const startPan = (event: PointerEvent<SVGSVGElement>): void => {
    if (rows || event.button !== 0 || (event.target instanceof Element && event.target.closest('[data-graph-node]') !== null)) return
    setHover(undefined)
    drag.current = { x: event.clientX, y: event.clientY, camera }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const movePan = (event: PointerEvent<SVGSVGElement>): void => {
    const start = drag.current
    const element = svg.current
    if (start === undefined || element === null) return
    const ratio = element.getScreenCTM()?.a
    if (ratio === undefined || ratio <= 0) return
    updateCamera(() => ({ ...start.camera, x: start.camera.x + (event.clientX - start.x) / ratio,
      y: start.camera.y + (event.clientY - start.y) / ratio }))
  }
  const focused = hover?.id
  const previewNode = nodes.find(node => node.id === focused)
  const linked = new Set<string>(focused === undefined ? [] : [focused])
  for (const edge of edges) {
    if (edge.from.id === focused) linked.add(edge.to.id)
    if (edge.to.id === focused) linked.add(edge.from.id)
  }
  return (
    <div ref={stage} className={css.galaxy}>
      <GraphPond seed={workspaceId} active={active} />
      <div className={rows ? css.rows : css.orbits} data-project-rows={rows || undefined}
        onScroll={(event) => {
          const current = document.activeElement
          if (current instanceof SVGGElement && current.dataset.graphId === hover?.id && event.currentTarget.contains(current)) {
            const bounds = event.currentTarget.getBoundingClientRect()
            const box = current.getBoundingClientRect()
            if (box.bottom > bounds.top && box.top < bounds.bottom && current.dataset.graphId !== undefined) {
              preview(current.dataset.graphId, current)
              return
            }
          }
          setHover(undefined)
        }}>
        <svg ref={svg} viewBox={rows ? undefined : '-420 -290 840 580'} className={css.chart} tabIndex={0} aria-label={t('viewport')}
          style={rows ? { height: rowHeight * nodes.length, zoom: camera.scale } : undefined}
          onPointerDown={startPan} onPointerMove={movePan} onLostPointerCapture={() => { drag.current = undefined }}
          onWheel={(event) => { if (!rows) zoom(event.deltaY < 0 ? 1.08 : 1 / 1.08) }} onKeyDown={onCanvasKey}>
          <defs><radialGradient id={gradient}><stop offset="0" stopColor="currentColor" stopOpacity="0.24" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient></defs>
          <g transform={rows ? undefined : `translate(${camera.x} ${camera.y}) scale(${camera.scale})`}>
            {edges.map(({ from, to, dependency }) => <path key={`${from.id}/${to.id}`} fill="none"
              d={rows && !dependency ? `M${from.x} ${from.y} H16 V${to.y} H${to.x}` : `M${from.x} ${from.y} L${to.x} ${to.y}`}
              className={css.edge} data-link={from.id === focused || to.id === focused ? 'highlight' : dependency === true ? 'dependency' : 'relation'} />)}
            {nodes.map((node) => {
              const size = node.kind === 'project' ? 14 : node.kind === 'task' ? 8 : 5
              const active = node.taskStatus === 'running' || (node.kind === 'project' && running && !waiting)
              const status = node.kind === 'project' && waiting ? t('taskStatus.waiting_input')
                : active ? t('taskStatus.running') : node.taskStatus === undefined ? undefined : t(`taskStatus.${node.taskStatus}`)
              const label = [t(node.kind), node.label, status].filter(part => part !== undefined).join(' · ')
              return <g key={node.id} role="button" tabIndex={0} aria-label={label} aria-disabled={onSelect === undefined || undefined}
                aria-describedby={node.id === focused ? previewId : undefined}
                data-graph-id={node.id} data-graph-node={node.kind} data-task-state={node.taskStatus}
                data-muted={hover !== undefined && !linked.has(node.id)}
                data-checked={node.checked} className={css.node} transform={`translate(${node.x} ${node.y})`}
                onPointerEnter={(event) => { preview(node.id, event.currentTarget) }} onPointerLeave={() => { setHover(undefined) }}
                onFocus={(event) => { preview(node.id, event.currentTarget) }} onBlur={() => { setHover(undefined) }}
                onClick={() => { setHover(undefined); onSelect?.(node) }} onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setHover(undefined); onSelect?.(node) }
                  else if (event.key === 'Escape') setHover(undefined)
                }}>
                {rows && <rect x={-24} y={-28} width="85%" height={56} rx={8} fill="transparent" />}
                <circle r={Math.max(21, size * 2.5)} fill={`url(#${gradient})`} />
                {active && <circle className={css.pulse} data-graph-running="" r={size + 7} />}
                <circle className={css.orbit} r={size + 4} />
                <circle className={css.core} r={size} />
                <text x={rows ? 34 : 0} y={rows ? status ? -3 : 5 : size + 21} textAnchor={rows ? 'start' : 'middle'} className={css.nodeLabel}>{node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}</text>
                {status !== undefined && <text x={rows ? 34 : 0} y={rows ? 17 : size + 37} textAnchor={rows ? 'start' : 'middle'} className={css.nodeStatus} aria-hidden="true">
                  {status}
                </text>}
              </g>
            })}
          </g>
        </svg>
      </div>
      <canvas ref={canvas} className={css.ripple} aria-hidden="true" data-project-ripple />
      {hover !== undefined && previewNode !== undefined && (
        <div id={previewId} role="tooltip" className={css.preview} style={{ left: hover.x, top: hover.y }}>
          <span>{t(previewNode.kind)}</span>
          <strong>{previewNode.label}</strong>
          {previewNode.kind === 'task' && <p>{t(previewNode.checked === true ? 'recorded' : 'waiting')}</p>}
          {previewNode.taskStatus !== undefined && <p>{t(`taskStatus.${previewNode.taskStatus}`)}</p>}
          {previewNode.evidenceCount !== undefined && previewNode.artifactCount !== undefined && <p>
            {t('graphCounts', { evidence: previewNode.evidenceCount, artifacts: previewNode.artifactCount })}
          </p>}
          {previewNode.detail !== undefined && <p>{previewNode.detail}</p>}
          {previewNode.tool !== undefined && <p>{t('tool')} · {previewNode.tool}</p>}
          {previewNode.seq !== undefined && <p>{t('event', { seq: previewNode.seq })}</p>}
        </div>
      )}
    </div>
  )
}

/**
 * Render project relationships with one action back to the project's conversation.
 * @param props - the current workspaces, graph reader, and navigation actions.
 * @returns the main panel.
 */
export function ProjectGraph({
  t, useWorkspaces, useProjectGraphSelection, useProjectCamera, useProjectView, useWorkbenchSnapshot, updateCamera,
  usePanelInfo, sessionId, inputActions, useInput, useSessionStatus, transcript, graphTranscript, activity, memberApproval,
  closeHistory, closeProjectView, openConversation, readGraph, retryList, publishInboxCount, workbench, routerAction,
  readArtifact, reviewArtifact, useRemoteAccess, openData,
}: GraphProps) {
  const canReview = useRemoteAccess('projectTransfer/reviewArtifact')
  const list = useWorkspaces(state => state)
  const items = list.items
  const selection = useProjectGraphSelection(value => value)
  const camera = useProjectCamera(value => value)
  const view = useProjectView(value => value)
  const workbenchRead = useWorkbenchSnapshot(snapshot => snapshot.enabled && view?.kind === 'workbench'
    ? snapshot.projects.get(view.workspaceId) : undefined)
  const workbenchEnabled = useWorkbenchSnapshot(snapshot => snapshot.enabled)
  const project = items.find(item => item.workspaceId === selection) ?? (view?.kind === 'workbench' ? undefined : items[0])
  const history = usePanelInfo(info => sessionId !== undefined && info.projectHistory?.sessionId === sessionId
    ? info.projectHistory : undefined)
  const historyOpen = history !== undefined
  const draftTarget = useInput(input => input.claim?.name === 'team-message' ? input.claim.token.trim() : undefined)
  const canAddress = useInput(input => input.phase === 'plain' && input.draft === '' && input.attachmentIds.length === 0)
  const inspectingWorkbenchHistory = history?.inWorkbench === true && workbenchEnabled && view?.kind === 'workbench'
  const workspaceId = project?.workspaceId
  const [loaded, setLoaded] = useState<GraphView>()
  const snapshot = workspaceId !== undefined && loaded?.id === workspaceId ? loaded : undefined
  const readable = snapshot?.projection !== undefined && snapshot.failed === undefined
  const listPending = project === undefined && list.state !== 'idle'
  const denied = listPending || snapshot?.failed === 'unavailable'
  const viewKind = !historyOpen && view?.workspaceId === workspaceId ? view?.kind : undefined
  const [clock, setClock] = useState<HTMLDivElement | null>(null)
  const running = activity?.running === true
  const waiting = activity?.waiting === true
  const [result, setResult] = useState<typeof sessionId>()
  const surface = useRef<HTMLDivElement>(null)
  const output = useRef<HTMLDivElement>(null)
  const origin = useRef('project')
  const resultOpen = !denied && (historyOpen || (sessionId !== undefined && result === sessionId))
  const auto = !historyOpen && resultOpen
  const dismissed = useRef<typeof sessionId>(undefined)
  useEffect(() => {
    if (!running && !waiting) dismissed.current = undefined
    if ((viewKind !== undefined && viewKind !== 'graph') || historyOpen) {
      setResult(undefined)
    } else if ((running || waiting) && dismissed.current !== sessionId) {
      origin.current = surface.current?.querySelector<SVGGElement>('[data-task-state="running"]')?.dataset.graphId ?? 'project'
      setResult(sessionId)
    }
  }, [running, waiting, sessionId, viewKind, historyOpen])
  useLayoutEffect(() => {
    const pane = output.current
    if (!resultOpen || !pane) return
    const core = surface.current?.querySelector<SVGCircleElement>('[data-graph-id="' + origin.current + '"] circle')
    if (!core) return
    const point = core.getBoundingClientRect()
    const frame = pane.parentElement?.getBoundingClientRect()
    if (!frame) return
    pane.style.transformOrigin = [point.left + point.width / 2 - frame.left - pane.offsetLeft,
      point.top + point.height / 2 - frame.top - pane.offsetTop]
      .map(value => String(value) + 'px').join(' ')
  }, [resultOpen, sessionId, history?.request])
  const dismiss = (): void => {
    if (running || waiting) dismissed.current = sessionId
    setResult(undefined)
    if (historyOpen) closeHistory()
    const anchor = surface.current
    requestAnimationFrame(() => {
      const target = anchor?.querySelector<SVGGElement | HTMLButtonElement>('[data-graph-id="' + origin.current + '"]')
      if (target === null || target === undefined) return
      const group = target.closest('details')
      if (group && !group.open) group.open = true
      target.focus({ preventScroll: !target.closest('[data-project-rows], [data-project-branches]') })
    })
  }
  const [records, setRecords] = useState<{ id: WorkspaceId; data?: SessionWorkbenchRecords; failed?: boolean }>()
  const [revealed, setRevealed] = useState(false)
  const [roomRetry, setRoomRetry] = useState(0)
  const [retry, setRetry] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const [referenceFailed, setReferenceFailed] = useState(false)
  const readRecords = workbench.readRecords
  const workbenchOpen = workbenchEnabled && (view?.kind === 'workbench' || view?.returnTo === 'workbench')
    && view.workspaceId === workspaceId
  useLayoutEffect(() => {
    if (!workbenchOpen) {
      setRevealed(false)
      setRecords(undefined)
    }
  }, [workbenchOpen])
  useEffect(() => {
    if (!workbenchOpen || readRecords === undefined) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let entering = true
    let localAgents: SessionWorkbenchRecords['localAgents']
    const refreshRecords = async (): Promise<void> => {
      try {
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)])
        const data = await readRecords(workspaceId, signal, entering)
        signal.throwIfAborted()
        if (entering) localAgents = data?.localAgents
        entering = data === null
        setRecords(data === null ? { id: workspaceId } : { id: workspaceId,
          data: localAgents === undefined ? data : { ...data, localAgents } })
      } catch (error: unknown) {
        if (!abort.signal.aborted) {
          setRecords({ id: workspaceId, failed: true })
          console.warn('Could not load collaboration records', error)
        }
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(() => { void refreshRecords() }, refreshMs)
      }
    }
    void refreshRecords()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [workspaceId, workbenchOpen, readRecords, roomRetry])
  useLayoutEffect(() => {
    if (loaded === undefined || loaded.id === workspaceId) return
    publishInboxCount({ workspaceId: loaded.id, total: 0 })
    setLoaded(undefined)
    setResult(undefined)
    setReferenceFailed(false)
  }, [loaded, workspaceId, publishInboxCount])
  useEffect(() => {
    if (denied && historyOpen) closeHistory()
  }, [denied, historyOpen, closeHistory])
  useEffect(() => {
    if (readable && workspaceId !== undefined && !inspectingWorkbenchHistory) openConversation(workspaceId)
  }, [workspaceId, readable, openConversation, inspectingWorkbenchHistory])
  useEffect(() => {
    if (workspaceId === undefined) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async (): Promise<void> => {
      const started = performance.now()
      try {
        const data = await readGraph(workspaceId, abort.signal)
        if (abort.signal.aborted) return
        if (data === 'unavailable') {
          setLoaded({ id: workspaceId, failed: 'unavailable' })
          publishInboxCount({ workspaceId, total: 0 })
        } else {
          const now = Date.now()
          const board = buildProjectBoard(data, now)
          const inbox = buildProjectInbox(data, board, now)
          setLoaded({ id: workspaceId, projection: { data, board, inbox } })
          publishInboxCount({ workspaceId, total: inbox.total })
        }
      } catch {
        if (!abort.signal.aborted) setLoaded(previous => ({ id: workspaceId,
          ...(previous?.id === workspaceId && previous.projection !== undefined ? { projection: previous.projection } : {}),
          failed: navigator.onLine ? 'error' : 'offline' }))
        if (!abort.signal.aborted) console.warn('Could not load project graph')
      } finally {
        if (!abort.signal.aborted) {
          setRetrying(false)
          timer = setTimeout(() => { void refresh() }, Math.max(0, refreshMs - (performance.now() - started)))
        }
      }
    }
    void refresh()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [workspaceId, readGraph, publishInboxCount, retry])

  const data = snapshot?.projection?.data
  const board = snapshot?.projection?.board ?? emptyBoard
  const inbox = snapshot?.projection?.inbox ?? emptyInbox
  const { nodes, edges } = useMemo(() => project === undefined || data === undefined ? { nodes: [], edges: [] }
    : layout(project, data, board, t), [project, data, board, t])
  const node = history?.node
  const select = (item: GraphNode): void => {
    if (workspaceId !== undefined && readable) {
      origin.current = item.id
      setReferenceFailed(false)
      const { kind, label, detail, seq, tool } = item
      openConversation(workspaceId, seq ?? null, { kind, label,
        ...detail === undefined ? {} : { detail }, ...seq === undefined ? {} : { seq },
        ...tool === undefined ? {} : { tool },
      })
    }
  }
  const reference = (): void => {
    if (!readable || node === undefined || inputActions === undefined) return
    const quote = [t('referenceText', { kind: t(node.kind), label: node.label }), node.detail,
      node.tool === undefined ? undefined : `${t('tool')} · ${node.tool}`,
      node.seq === undefined ? undefined : t('event', { seq: node.seq })].filter(line => line !== undefined).join('\n')
    if (inputActions.insertQuote(quote)) dismiss()
    else setReferenceFailed(true)
  }
  const openRecord = (position: number, seq?: number): void => {
    const item = nodes.find(node => node.id === 'task:' + String(position))
    if (!readable || item === undefined) return
    closeProjectView()
    select(seq === undefined ? item : { ...item, seq })
  }
  const boardOpen = viewKind === 'board'
  const inboxOpen = viewKind === 'inbox'
  const notice = snapshot?.failed === undefined ? undefined : (
    <div className={css.notice} data-inline={boardOpen || inboxOpen || viewKind === 'timeline' || undefined} role="status">
      <IconWarningOutlineRegular size={16} className={css.noticeIcon} />
      <div className={css.noticeCopy}>
        <strong>{t(snapshot.failed === 'offline' ? 'boardOffline' : 'failure')}</strong>
        <span>{t(snapshot.failed === 'unavailable' ? 'boardUnavailable'
          : data === undefined ? 'failureEmpty' : 'failureCached')}</span>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={() => {
        setRetrying(true)
        setRetry(n => n + 1)
      }}>{t(retrying ? 'retrying' : 'retry')}</Button>
    </div>
  )
  if (workbenchEnabled && view?.kind === 'workbench' && (!historyOpen || inspectingWorkbenchHistory)) {
    const read: WorkbenchRead = workspaceId !== view.workspaceId || denied ? { status: 'unavailable' }
      : snapshot?.failed ? { status: snapshot.failed }
        : records?.failed && records.id === workspaceId ? { status: 'error' } : workbenchRead ?? { status: 'loading' }
    const { setPermission, grantWrite, execute } = workbench
    const currentRecords = !denied && records?.id === view.workspaceId ? records.data : undefined
    const lead = currentRecords?.lead
    const { returnToLead } = workbench
    return <ProjectWorkbench key={view.workspaceId} {...project === undefined ? {} : { projectTitle: project.title }}
      {...memberApproval === undefined ? {} : { memberApproval }} transcript={transcript} useSessionStatus={useSessionStatus}
      {...draftTarget === undefined ? {} : { draftTarget }}
      {...!historyOpen && workbenchOpen && (!revealed || (readRecords && records?.id !== workspaceId))
        ? { entering: setRevealed } : {}}
      view={view.workbenchTab ?? 'team'} setView={workbench.selectTab}
      {...history === undefined ? {} : {
        history: { sessionId: history.sessionId, close: lead === undefined || returnToLead === undefined
          ? closeHistory : () => { returnToLead(lead) } },
      }}
      {...!historyOpen && inputActions !== undefined && canAddress && sessionId === lead
        ? { addressMember: (name, signal) => inputActions.selectCommand(`@${name}`, signal) } : {}}
      {...setPermission === undefined ? {} : {
        setPermission: (selection, signal) => setPermission({ workspaceId: view.workspaceId, ...selection }, signal),
      }}
      {...execute === undefined ? {} : {
        execute: async (command, signal) => {
          const result = await execute({ workspaceId: view.workspaceId, command }, signal)
          if (!signal.aborted) setRetry(value => value + 1)
          return result
        },
      }}
      {...grantWrite === undefined ? {} : {
        grantWrite: (request, signal) => grantWrite({ workspaceId: view.workspaceId, ...request }, signal),
      }}
      {...currentRecords === undefined ? {} : { projectRecords: currentRecords }}
      room={data?.room} read={read} projectCards={board.byTask} onBack={closeProjectView}
      openHistory={() => { workbench.openHistory(view.workspaceId) }}
      openSession={workbench.openSession} openRecord={(position, seq) => {
        const item = nodes.find(node => node.id === 'task:' + String(position))
        if (item !== undefined) select(seq === undefined ? item : { ...item, seq })
      }} retry={() => {
        workbench.retry(view.workspaceId)
        if (snapshot?.failed) setRetry(value => value + 1)
        setRoomRetry(value => value + 1)
      }} t={t} />
  }
  const readVersion: ReadArtifact | undefined = project && readable && readArtifact
    ? (artifactId, signal) => readArtifact({ workspaceId: project.workspaceId, artifactId }, signal) : undefined
  const reviewVersion: ReviewArtifact | undefined = project && readable && canReview && reviewArtifact
    ? async (selection, signal) => {
      try {
        return await reviewArtifact({ workspaceId: project.workspaceId, ...selection }, signal)
      } finally {
        if (!signal.aborted) setRetry(value => value + 1)
      }
    } : undefined
  if (boardOpen && project !== undefined) {
    return <ProjectBoard key={project.workspaceId} project={project} model={board} attentionCount={inbox.total}
      {...data?.goal === undefined ? {} : { goal: data.goal }}
      readArtifact={readVersion} reviewArtifact={reviewVersion}
      loading={snapshot === undefined} feedback={notice} onBack={closeProjectView} openRecord={openRecord} t={t} />
  }
  if (inboxOpen && project !== undefined) {
    const room = data?.room
    const execute = workbench.execute
    return <ProjectInbox readArtifact={readVersion} reviewArtifact={reviewVersion}
      {...openData && readable && { openData: () => { openData(project.workspaceId) } }}
      {...room && execute && readable && {
        resolveMention: async (position, signal) => {
          const result = await execute({ workspaceId: project.workspaceId,
            command: { kind: 'resolve-mention', leadId: room.leadId, position } }, signal)
          if (!signal.aborted) setRetry(value => value + 1)
          return result.kind === 'room-updated'
        },
      }} key={project.workspaceId} {...routerAction && readable && { routerAction }} project={project} model={inbox} board={board}
      loading={snapshot === undefined} feedback={notice} onBack={closeProjectView} openRecord={openRecord}
      openConversation={() => {
        closeProjectView()
        openConversation(project.workspaceId)
      }} t={t} />
  }
  if (project !== undefined && viewKind === 'timeline') {
    const milestones = nodes.filter(node => node.seq !== undefined
      && (node.kind === 'project' || node.kind === 'decision' || node.kind === 'evidence'))
      .sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0))
      .map(item => ({
        id: item.id,
        title: item.kind === 'project' ? data?.goal ?? item.label : item.label,
        ...item.seq === undefined ? {} : { seq: item.seq },
        ...item.detail === undefined || item.kind === 'project' ? {} : { detail: item.detail },
        ...readable && { inspect: () => { closeProjectView(); select(item) } },
      }))
    return <ProjectTimeline key={project.workspaceId} project={project} milestones={milestones} feedback={notice}
      {...view?.returnTo === 'workbench' ? { backLabel: t('workbenchReturn') } : {}}
      onBack={closeProjectView} t={t} />
  }
  return (
    <main className={css.page} aria-label={t('graph')} data-project-read-blocked={listPending || (project !== undefined && !readable) || undefined}>
      {resultOpen && <ProjectToolbar leading={<>
        <Button variant="outline" className={toolbar.button} onClick={dismiss}>{t(auto ? 'collapseResult' : 'back')}</Button>
        <strong className={toolbar.title}>{node?.label ?? project?.title}</strong>
      </>} trailing={node !== undefined && <Button variant="outline" className={toolbar.button} disabled={!readable} onClick={reference}>{t('reference')}</Button>} />}
      {historyOpen && referenceFailed && <span role="status">{t('referenceUnavailable')}</span>}
      <div ref={surface} className={css.surface} data-expanded={resultOpen || undefined}>
        <div className={css.sky} inert={resultOpen} aria-hidden={resultOpen || undefined}>
          {listPending && <WorkspaceListStatus snapshot={list} retry={retryList} t={t} />}
          {!listPending && project === undefined && <div className={css.empty}><IconWorkspaceTreeOutlineRegular size={34} /><p>{t('noProjects')}</p></div>}
          {project !== undefined && snapshot === undefined && <p className={css.empty} role="status">{t('graphLoading')}</p>}
          {nodes.length > 40 && nodes[0] !== undefined
            ? <ProjectBranches key={workspaceId} root={nodes[0]} nodes={nodes} running={running} waiting={waiting}
              scale={camera.scale} onSelect={readable ? select : undefined} t={t} />
            : nodes.length > 0 && workspaceId !== undefined && <Galaxy key={workspaceId} workspaceId={workspaceId} active={!resultOpen}
              running={running} waiting={waiting} nodes={nodes} edges={edges} camera={camera}
              updateCamera={updateCamera} onSelect={readable ? select : undefined} t={t} />}
        </div>
        {notice}
        <div ref={output} className={css.results} data-graph-results="" data-open={resultOpen || undefined}
          aria-hidden={!resultOpen} inert={!resultOpen} onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.defaultPrevented && event.target instanceof Element
              && event.currentTarget.contains(event.target) && !event.target.closest('[role="dialog"], [role="menu"], dialog')) {
              dismiss()
            }
          }}>
          {!denied && node?.kind === 'task' && (
            <section className={css.criteria} data-project-task-criteria="" aria-label={t('boardChecks')} tabIndex={0}>
              <strong>{t('boardChecks')}</strong>
              <p>{node.detail?.trim() ? node.detail : t('boardNone')}</p>
            </section>
          )}
          <div className={css.output} data-conversation-scroll="" data-project-history={historyOpen ? '' : undefined}>
            {!denied && (graphTranscript === undefined ? transcript : graphTranscript(clock))}
          </div>
        </div>
        <div ref={setClock} className={css.clock} data-graph-clock="" />
      </div>
    </main>
  )
}
