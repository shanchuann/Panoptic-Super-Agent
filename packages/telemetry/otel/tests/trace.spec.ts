import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { TraceReporter, type TraceOptions } from '../src/trace.ts'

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

function reporter(url: string, exporter: Partial<TraceOptions['exporter']> = {}) {
  const onFailure = vi.fn()
  const sender = new TraceReporter({
    exporter: { url, timeoutMillis: 1000, ...exporter },
    resourceAttributes: { 'service.name': 'trace-test' }, scope: { name: 'trace-test' },
    processor: { scheduledDelayMillis: 60_000 }, onFailure,
  })
  cleanup.push(() => sender.shutdown())
  return { sender, onFailure }
}

interface WireSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  attributes?: { key: string; value: Record<string, unknown> }[]
  status?: { code: number }
}

async function captured() {
  const bodies: string[] = []
  const url = await collector((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => { chunks.push(chunk as Buffer) })
    req.on('end', () => { bodies.push(Buffer.concat(chunks).toString('utf8')); res.end('{}') })
  })
  const spans = () => bodies.flatMap((body) => {
    const parsed = JSON.parse(body) as { resourceSpans: { scopeSpans: { spans: WireSpan[] }[] }[] }
    return parsed.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans))
  })
  return { url, bodies, spans }
}

it('exports real SDK spans with nested parent identifiers', async () => {
  const { url, bodies, spans } = await captured()
  const { sender, onFailure } = reporter(url)
  let outerId = ''
  let innerId = ''
  let traceId = ''
  sender.withSpan('project', { attributes: { 'pcs.project.id': 'project-1' } }, (project) => {
    outerId = project.spanContext().spanId
    traceId = project.spanContext().traceId
    sender.withSpan('run', {}, (run) => {
      innerId = run.spanContext().spanId
      expect(run.spanContext().traceId).toBe(traceId)
      expect(sender.currentSpan()?.spanContext().spanId).toBe(innerId)
    })
  })
  await sender.shutdown()
  expect(onFailure).not.toHaveBeenCalled()
  expect(bodies).toHaveLength(1)
  const exported = spans()
  expect(exported.map(span => span.name).sort()).toEqual(['project', 'run'])
  expect(exported.every(span => span.traceId === traceId && /^[0-9a-f]{32}$/u.test(span.traceId))).toBe(true)
  expect(exported.every(span => /^[0-9a-f]{16}$/u.test(span.spanId))).toBe(true)
  const run = exported.find(span => span.name === 'run')
  const project = exported.find(span => span.name === 'project')
  expect(run?.parentSpanId).toBe(outerId)
  expect(project?.parentSpanId).toBeUndefined()
  expect(project?.attributes).toContainEqual({ key: 'pcs.project.id', value: { stringValue: 'project-1' } })
  expect(innerId).not.toBe('')
})

it('attaches an explicit parent across independent event callbacks', async () => {
  const { url, spans } = await captured()
  const { sender } = reporter(url)
  const project = sender.startSpan('project')
  const tool = sender.startSpan('tool', { parent: project, attributes: { 'pcs.tool.name': 'read' } })
  tool.end()
  project.end()
  await sender.shutdown()
  const exported = spans()
  const projectSpan = exported.find(span => span.name === 'project')
  const toolSpan = exported.find(span => span.name === 'tool')
  expect(toolSpan?.traceId).toBe(project.spanContext().traceId)
  expect(toolSpan?.parentSpanId).toBe(project.spanContext().spanId)
  expect(projectSpan?.spanId).toBe(project.spanContext().spanId)
})

it('marks failed spans without exporting arbitrary error text', async () => {
  const { url, spans } = await captured()
  const { sender } = reporter(url)
  expect(() => sender.withSpan('tool', { attributes: { 'pcs.tool.name': 'write' } }, (span) => {
    span.setError()
    throw new Error('super-secret-prompt-body')
  })).toThrow('super-secret-prompt-body')
  await sender.shutdown()
  const exported = spans()
  expect(exported).toHaveLength(1)
  expect(exported[0]?.status?.code).toBe(2)
  expect(JSON.stringify(exported)).not.toContain('super-secret-prompt-body')
  expect(JSON.stringify(exported)).not.toContain('super-secret')
})

it('discards queued spans when shutdown is cancelled before export', async () => {
  let requests = 0
  const url = await collector((req, res) => {
    requests++
    req.resume()
    req.on('end', () => { res.end('{}') })
  })
  const { sender, onFailure } = reporter(url)
  sender.withSpan('project', {}, () => {})
  await sender.shutdown(AbortSignal.abort())
  expect(requests).toBe(0)
  expect(onFailure).toHaveBeenCalledWith('Project trace export failed', expect.any(Error))
})
