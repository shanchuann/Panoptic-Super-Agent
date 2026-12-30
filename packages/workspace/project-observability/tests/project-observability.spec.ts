import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import OTel from '@deepseek-ai/dsh-otel'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import ProjectObservability, { type Config } from '../src/index.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  try { for (const dispose of cleanup.splice(0).reverse()) await dispose() }
  finally { vi.restoreAllMocks() }
})

async function collector(listener: RequestListener) {
  const server = createServer(listener)
  server.on('clientError', (_error, socket) => { socket.destroy() })
  cleanup.push(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('collector has no port')
  return `http://127.0.0.1:${address.port}/v1/traces`
}

interface WireSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  attributes?: { key: string; value: Record<string, unknown> }[]
  status?: { code: number }
}

function attributes(span: WireSpan | undefined): Record<string, unknown> {
  return Object.fromEntries((span?.attributes ?? []).map(item => [
    item.key, item.value.stringValue ?? item.value.intValue ?? item.value.boolValue,
  ]))
}

const project = WorkspaceId('project-1')
const session = SessionId('session-1')
const baseTime = 1_800_000_000_000

function projectRecord() {
  return {
    sessionId: session,
    runs: [{ id: 'run-1', taskId: 'task-1', sessionId: session, startedAt: baseTime, status: 'running' }],
    tasks: [{ id: 'task-1', runId: 'run-1' }],
  }
}

interface Harness {
  ctx: Context
  requests: string[]
  spans: () => WireSpan[]
  emitAudit: (entry: Record<string, unknown>) => void
  emitToolCall: (callId: string, name: string, argumentsText: string, at: number, sessionId?: SessionId) => void
  emitToolResult: (callId: string, isError: boolean, content: string, at: number, sessionId?: SessionId) => void
}

async function boot(config: Partial<Config> = {}, url?: string): Promise<Harness> {
  const requests: string[] = []
  const address = url ?? await collector((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => { chunks.push(chunk as Buffer) })
    req.on('end', () => { requests.push(Buffer.concat(chunks).toString('utf8')); res.end('{}') })
  })
  const ctx = new Context()
  cleanup.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(OTel)
  const owners = new Map<string, WorkspaceId>([[String(session), project]])
  ctx.provide('workspaceRegistry', {
    projects: {
      ownerOf: (id: string) => owners.get(id),
      readProject: (id: string) => id === String(project) ? projectRecord() : undefined,
    },
  } as never)
  await ctx.plugin(ProjectObservability, {
    enabled: true,
    exporter: { url: address, timeoutMillis: 1000 },
    processor: { scheduledDelayMillis: 60_000 },
    ...config,
  })
  const spans = () => requests.flatMap((body) => {
    const parsed = JSON.parse(body) as { resourceSpans: { scopeSpans: { spans: WireSpan[] }[] }[] }
    return parsed.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans))
  })
  const emitAudit = (entry: Record<string, unknown>): void => {
    ctx.emit('workspace/project-audit', { workspaceId: project, entry } as never)
  }
  const emitToolCall = (callId: string, name: string, argumentsText: string, at: number, sessionId = session): void => {
    ctx.emit('session/event', { id: sessionId } as never, {
      type: 'tool/call', seq: 1, time: at,
      data: { turn: 1, step: 1, callId, name, arguments: argumentsText },
    } as never)
  }
  const emitToolResult = (callId: string, isError: boolean, content: string, at: number, sessionId = session): void => {
    ctx.emit('session/event', { id: sessionId } as never, {
      type: 'tool/result', seq: 2, time: at,
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: callId, isError, content: [{ type: 'text', text: content }] } },
    } as never)
  }
  return { ctx, requests, spans, emitAudit, emitToolCall, emitToolResult }
}

it('links project, Run, tool, verification, and audit spans with real trace and parent identifiers', async () => {
  const harness = await boot()
  harness.emitAudit({ commandId: 'cmd-1', correlationId: 'corr-1', actor: 'host', sessionId: session, action: 'run.created', target: 'run-1', to: 'queued', at: baseTime + 1000 })
  harness.emitToolCall('call-1', 'read', '{"path":"/secret/plan.md"}', baseTime + 2000)
  harness.emitToolResult('call-1', false, 'secret tool output', baseTime + 2500)
  harness.emitAudit({ commandId: 'cmd-2', correlationId: 'corr-1', actor: 'host', sessionId: session, action: 'task.state_changed', target: 'task-1', from: 'running', to: 'verifying', at: baseTime + 3000 })
  harness.emitAudit({ commandId: 'cmd-3', correlationId: 'corr-1', actor: 'host', sessionId: session, action: 'run.ended', target: 'run-1', from: 'running', to: 'succeeded', at: baseTime + 4000 })
  await harness.ctx.fiber.dispose()
  const spans = harness.spans()
  const byName = (name: string) => spans.find(span => span.name === name)
  const projectSpan = byName('project')
  const runSpan = byName('run')
  const toolSpan = byName('tool.read')
  const verification = byName('verification.task')
  const created = byName('audit.run.created')
  const taskAudit = byName('audit.task.state_changed')
  const ended = byName('audit.run.ended')
  expect([projectSpan, runSpan, toolSpan, verification, created, taskAudit, ended].every(span => span !== undefined)).toBe(true)
  expect(new Set(spans.map(span => span.traceId)).size).toBe(1)
  expect(projectSpan?.traceId).toMatch(/^[0-9a-f]{32}$/u)
  expect(runSpan?.parentSpanId).toBe(projectSpan?.spanId)
  expect(toolSpan?.parentSpanId).toBe(runSpan?.spanId)
  expect(verification?.parentSpanId).toBe(runSpan?.spanId)
  expect(created?.parentSpanId).toBe(runSpan?.spanId)
  expect(taskAudit?.parentSpanId).toBe(verification?.spanId)
  expect(ended?.parentSpanId).toBe(runSpan?.spanId)
  expect(attributes(toolSpan)).toMatchObject({ 'pcs.span.kind': 'tool', 'pcs.tool.name': 'read', 'pcs.tool.outcome': 'ok', 'pcs.project.id': 'project-1', 'pcs.run.id': 'run-1' })
  expect(attributes(verification)).toMatchObject({ 'pcs.span.kind': 'verification', 'pcs.verification.kind': 'task', 'pcs.verification.outcome': 'verifying', 'pcs.task.id': 'task-1' })
  expect(attributes(created)).toMatchObject({ 'pcs.span.kind': 'audit', 'pcs.audit.action': 'run.created', 'pcs.audit.command_id': 'cmd-1', 'pcs.audit.correlation_id': 'corr-1', 'pcs.audit.actor': 'host', 'pcs.audit.target': 'run-1', 'pcs.audit.to': 'queued' })
  expect(attributes(taskAudit)).toMatchObject({ 'pcs.audit.action': 'task.state_changed', 'pcs.audit.from': 'running', 'pcs.audit.to': 'verifying' })
  expect(attributes(ended)).toMatchObject({ 'pcs.audit.action': 'run.ended', 'pcs.audit.to': 'succeeded' })
})

it('never exports prompt, result, argument, reason, or secret content', async () => {
  const harness = await boot()
  const secret = 'TOP-SECRET-PROMPT-BODY-9f3a'
  harness.emitAudit({ commandId: 'cmd-1', correlationId: 'corr-1', actor: 'host', sessionId: session, action: 'auth/denied', target: 'tool/x', reason: secret, at: baseTime + 1000 })
  harness.emitAudit({ commandId: 'cmd-2', correlationId: 'corr-1', actor: 'host', sessionId: session, action: 'worker.test', target: 'run-1', reason: secret, at: baseTime + 1200 })
  harness.emitToolCall('call-1', 'write', JSON.stringify({ content: secret }), baseTime + 2000)
  harness.emitToolResult('call-1', true, secret, baseTime + 2200)
  await harness.ctx.fiber.dispose()
  const raw = harness.requests.join('\n')
  expect(harness.requests.length).toBeGreaterThan(0)
  expect(raw).not.toContain(secret)
  expect(raw).not.toContain('TOP-SECRET')
  const spans = harness.spans()
  const toolSpan = spans.find(span => span.name === 'tool.write')
  expect(attributes(toolSpan)['pcs.tool.outcome']).toBe('error')
  expect(toolSpan?.status?.code).toBe(2)
  for (const span of spans) {
    for (const key of Object.keys(attributes(span))) expect(key.startsWith('pcs.')).toBe(true)
  }
})

it('remains silent by default and sends no request without an endpoint', async () => {
  let requests = 0
  const url = await collector((req, res) => { requests++; req.resume(); req.on('end', () => { res.end('{}') }) })
  const ctx = new Context()
  cleanup.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(OTel)
  ctx.provide('workspaceRegistry', { projects: { ownerOf: () => undefined, readProject: () => undefined } } as never)
  await ctx.plugin(ProjectObservability, {})
  ctx.emit('workspace/project-audit', { workspaceId: project, entry: { action: 'run.created', target: 'run-1', at: baseTime } } as never)
  ctx.emit('session/event', { id: session } as never, { type: 'tool/call', seq: 1, time: baseTime, data: { turn: 1, step: 1, callId: 'c', name: 'read', arguments: '{}' } } as never)
  await ctx.fiber.dispose()
  expect(requests).toBe(0)
  expect(url).toContain('/v1/traces')
})

it('fails loud when enabled without a valid HTTP endpoint', async () => {
  const ctx = new Context()
  cleanup.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(OTel)
  ctx.provide('workspaceRegistry', { projects: { ownerOf: () => undefined, readProject: () => undefined } } as never)
  await expect(ctx.plugin(ProjectObservability, { enabled: true })).rejects.toThrow('exporter.url is required')
  const second = new Context()
  cleanup.push(async () => { await second.fiber.dispose() })
  await second.plugin(OTel)
  second.provide('workspaceRegistry', { projects: { ownerOf: () => undefined, readProject: () => undefined } } as never)
  await expect(second.plugin(ProjectObservability, { enabled: true, exporter: { url: 'ws://collector/v1/traces' } })).rejects.toThrow('must be http(s)')
})
