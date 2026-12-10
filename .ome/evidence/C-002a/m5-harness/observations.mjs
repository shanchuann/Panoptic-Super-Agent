import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function readSessions(repo, home) {
  const file = resolve(repo, 'packages/session/session-persistence-jsonl/src/zstd.ts')
  const { scanZstdFrames, createZstdFrameDecoder } = await import(pathToFileURL(file).href)
  const sessions = join(home, 'sessions')
  const files = readdirSync(sessions, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && /^session\.v4\.jsonl(?:\.zstd)?$/.test(file.name))
  const seen = new Set()
  return files.map(file => {
    const path = join(file.parentPath, file.name)
    const bytes = readFileSync(path)
    let raw = bytes
    let torn = false
    if (file.name.endsWith('.zstd')) {
      const scan = scanZstdFrames(bytes)
      torn = scan.tornStart !== undefined
      const decoder = createZstdFrameDecoder()
      try {
        raw = Buffer.concat(Array.from(decoder.decode(bytes, scan.frames), frame => Buffer.from(frame)))
      } finally {
        decoder.close()
      }
    }
    const [header, ...events] = raw.toString('utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (!header && torn) return null
    if (header?.type !== 'session' || header.version !== 4 || seen.has(header.id)) {
      throw new Error('Ambiguous session artifact')
    }
    seen.add(header.id)
    return { header, events, torn }
  }).filter(Boolean)
}

export async function sessionObservations(repo, home) {
  return (await readSessions(repo, home)).map(({ header, events, torn }) => {
    if (header.isSeeded) throw new Error('Seeded session outside the fresh-member protocol')
    const requests = events.filter(event => event.type === 'request/header').map(({ data }) => ({
      provider: data.header.config.provider,
      model: data.header.config.model,
      reasoningEffort: data.header.config.reasoningEffort,
    }))
    const fields = ['totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
    const usage = events.filter(event => ['assistant/message', 'assistant/attempt'].includes(event.type))
      .map(event => Object.fromEntries(fields.map(key => [key, event.data.usage?.[key] ?? null])))
    return {
      id: header.id, depth: header.delegationDepth, torn, requests, usage,
      eventSeqs: events.map(event => event.seq),
      titleUsageAvailable: !events.some(event => event.type === 'session/title-llm-request'),
      usageComplete: usage.length > 0 && usage.every(entry => Number.isSafeInteger(entry.totalTokens) && entry.totalTokens >= 0),
      messages: events.filter(event => event.type === 'user/message').length,
      turnsStarted: events.filter(event => event.type === 'turn/start').length,
      turnsEnded: events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind),
      titleRequests: events.filter(event => event.type === 'session/title-llm-request').map(({ data }) => ({
        provider: data.route.provider, model: data.route.model, reasoningEffort: data.reasoningEffort,
      })),
      approvalsAsked: events.filter(event => event.type === 'approval/asked').length,
      approvalsDecided: events.filter(event => event.type === 'approval/decided').length,
    }
  })
}
