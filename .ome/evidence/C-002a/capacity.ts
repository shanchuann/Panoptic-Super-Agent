/**
 * One-off capacity measurement for restoring team/message events (design 10.1).
 * Run with: pnpm exec tsx .ome/evidence/C-002a/capacity.ts
 *
 * The harness writes the same event envelopes a Lead Session would store, then
 * measures serialized log bytes, projected state/view bytes, and fold time.
 * It performs no model calls and needs no credentials.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { TeamId, TeamMessageId, TeamTaskId } from '../../../packages/experimental/agent-team/src/types.ts'
import { teamProjectionDefinition } from '../../../packages/experimental/agent-team/src/projection.ts'

const ROOT = SessionId('capacity-root')
const TEAM = TeamId(ROOT)
const MEMBER_COUNT = 16
const MEMBER_EVENTS = MEMBER_COUNT * 2
const MESSAGE_COUNT = 200
const TASK_COUNT = 16
const BASE_TIME = 1_700_000_000_000
const ROUNDS = 7

function envelope(type: string, seq: number, data: unknown): SessionEvent {
  return { type, seq, time: BASE_TIME + seq, data } as SessionEvent
}

function memberEvent(index: number, phase: 'provisioning' | 'active', seq: number): SessionEvent {
  return envelope('team/member', seq, {
    version: 2,
    teamId: TEAM,
    member: {
      id: SessionId(`member-${index}`),
      name: `member-${index}`,
      description: `capacity fixture member ${index}`,
      provider: 'spawn',
      context: 'fresh',
      phase,
    },
  })
}

function taskEvent(index: number, revision: number, seq: number): SessionEvent {
  return envelope('team/task', seq, {
    version: 2,
    teamId: TEAM,
    task: {
      id: TeamTaskId(`task-${index}`),
      revision,
      subject: `capacity task ${index}`,
      description: 'capacity fixture task',
      status: 'in_progress',
      blockedBy: [],
      writeScopes: [`packages/module-${index}/**`],
    },
  })
}

function messageEvents(storedBytes: number): SessionEvent[] {
  const text = 'x'.repeat(storedBytes)
  const events: SessionEvent[] = []
  for (let index = 0; index < MESSAGE_COUNT; index++) {
    const id = TeamMessageId(`message-${index}`)
    const targetId = SessionId(`member-${index % MEMBER_COUNT}`)
    const seq = MEMBER_EVENTS + TASK_COUNT + index * 2
    events.push(envelope('team/message/queued', seq, {
      version: 2,
      teamId: TEAM,
      message: {
        id,
        senderId: ROOT,
        senderName: 'lead',
        targetId,
        content: [{ type: 'text', text }],
      },
    }))
    events.push(envelope('team/message/delivered', seq + 1, {
      version: 2,
      teamId: TEAM,
      messageId: id,
      targetId,
    }))
  }
  return events
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function logBytes(events: readonly SessionEvent[]): number {
  return events.reduce((total, event) => total + jsonBytes(event) + 1, 0)
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

function fold(events: readonly SessionEvent[]): { stateBytes: number; viewBytes: number; elapsedMs: number } {
  // The projection definition only reads the header identity.
  let state = teamProjectionDefinition.init({ id: ROOT } as never)
  const start = performance.now()
  for (const event of events) state = teamProjectionDefinition.apply(state, event)
  const elapsedMs = performance.now() - start
  const view = teamProjectionDefinition.wire.view(state)
  return { stateBytes: jsonBytes(state), viewBytes: jsonBytes(view), elapsedMs }
}

function measure(events: readonly SessionEvent[]): {
  stateBytes: number
  viewBytes: number
  foldMedianMs: number
} {
  const timings: number[] = []
  let last = fold(events)
  for (let round = 0; round < ROUNDS; round++) {
    last = fold(events)
    timings.push(last.elapsedMs)
  }
  return { stateBytes: last.stateBytes, viewBytes: last.viewBytes, foldMedianMs: median(timings) }
}

const members = Array.from({ length: MEMBER_COUNT }, (_, index) => [
  memberEvent(index, 'provisioning', index * 2),
  memberEvent(index, 'active', index * 2 + 1),
]).flat()
const seedTasks = Array.from({ length: TASK_COUNT }, (_, index) => taskEvent(index, 1, MEMBER_EVENTS + index))
const base = [...members, ...seedTasks]
const baseBytes = logBytes(base)

const messageScenarios = [
  { label: '1KB message / full content', messageBytes: 1024, storedBytes: 1024 },
  { label: '64KB message / full content', messageBytes: 64 * 1024, storedBytes: 64 * 1024 },
  { label: '64KB message / 512B summary', messageBytes: 64 * 1024, storedBytes: 512 },
].map(({ label, messageBytes, storedBytes }) => {
  const messages = messageEvents(storedBytes)
  const all = [...base, ...messages]
  const result = measure(all)
  const messageLogBytes = logBytes(messages)
  return {
    label,
    messageBytes,
    storedBytes,
    messages: MESSAGE_COUNT,
    events: messages.length,
    messageLogBytes,
    perMessageBytes: Math.round(messageLogBytes / MESSAGE_COUNT),
    totalLogBytes: logBytes(all),
    exportDeltaBytes: messageLogBytes,
    exportDeltaPercent: Number(((messageLogBytes / baseBytes) * 100).toFixed(2)),
    stateBytes: result.stateBytes,
    viewBytes: result.viewBytes,
    foldMedianMs: Number(result.foldMedianMs.toFixed(3)),
  }
})

const taskEvents: SessionEvent[] = []
for (let index = 0; index < 400; index++) {
  taskEvents.push(taskEvent(index % TASK_COUNT, 2 + Math.floor(index / TASK_COUNT), MEMBER_EVENTS + TASK_COUNT + index))
}
const taskBaseline = measure([...base, ...taskEvents])

const report = {
  environment: { node: process.version, platform: process.platform },
  parameters: {
    members: MEMBER_COUNT,
    messages: MESSAGE_COUNT,
    tasks: TASK_COUNT,
    eventsPerMessage: 2,
    rounds: ROUNDS,
  },
  baseline: {
    events: base.length,
    logBytes: baseBytes,
    foldMedianMs: Number(taskBaseline.foldMedianMs.toFixed(3)),
  },
  messageScenarios,
  taskEventBaseline: {
    events: 400,
    logBytes: logBytes(taskEvents),
    stateBytes: taskBaseline.stateBytes,
    foldMedianMs: Number(taskBaseline.foldMedianMs.toFixed(3)),
  },
  decisionRule: {
    perMessageBytesMax: 4096,
    foldMedianMsMax: 100,
    exportDeltaPercentMax: 20,
    notes: [
      'exportDeltaPercent compares against the 48-event fixture baseline; apply the 20% rule to a real project session baseline.',
      'The client view excludes messages and stays at 4,617 B; the projection state and session log carry message content.',
    ],
  },
}

console.log('## Capacity measurement (design 10.1)')
console.log('')
console.log(`Node ${process.version} on ${process.platform}; ${MEMBER_COUNT} members, ${MESSAGE_COUNT} messages, ${ROUNDS} fold rounds.`)
console.log('')
console.log('| scenario | events | log delta | per message | state | client view | fold median |')
console.log('|---|---:|---:|---:|---:|---:|---:|')
for (const scenario of messageScenarios) {
  console.log([
    '|', scenario.label, '|', scenario.events, '|',
    `${scenario.messageLogBytes} B`, '|', `${scenario.perMessageBytes} B`, '|',
    `${scenario.stateBytes} B`, '|', `${scenario.viewBytes} B`, '|', `${scenario.foldMedianMs} ms |`,
  ].join(' '))
}
console.log('')
console.log(`Baseline (16 members + 16 tasks): ${baseBytes} B, fold ${report.baseline.foldMedianMs} ms.`)
console.log(`400 team/task events: fold ${report.taskEventBaseline.foldMedianMs} ms, state ${report.taskEventBaseline.stateBytes} B.`)
console.log('')
console.log(JSON.stringify(report, null, 2))

writeFileSync(
  fileURLToPath(new URL('./capacity-report.json', import.meta.url)),
  `${JSON.stringify(report, null, 2)}\n`,
)
