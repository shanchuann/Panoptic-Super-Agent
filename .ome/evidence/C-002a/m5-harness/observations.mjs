import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { directory } from './records.mjs'
// Recovery must never import code from a workspace that a participant could have edited.
import { scanZstdFrames, createZstdFrameDecoder } from '../../../../packages/session/session-persistence-jsonl/src/zstd.ts'

export async function readSessions(home) {
  const sessions = await directory(join(home, 'sessions'))
  const entries = readdirSync(sessions, { recursive: true, withFileTypes: true })
  if (entries.some(entry => entry.isSymbolicLink())) throw new Error('Linked session directory or file')
  const files = entries.filter(file => file.isFile() && /^session\.v4\.jsonl(?:\.zstd)?$/.test(file.name))
  const seen = new Set()
  return files.map(file => {
    const path = join(file.parentPath, file.name)
    if (lstatSync(path).nlink !== 1) throw new Error('Linked session artifact')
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
    if (raw.length && raw.at(-1) !== 10) torn = true
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    const [header, ...events] = text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (!header && torn) return null
    if (header?.type !== 'session' || header.version !== 4 || typeof header.id !== 'string' || !header.id
      || seen.has(header.id) || events.some((event, index) => event.seq !== index)) {
      throw new Error('Ambiguous session artifact')
    }
    seen.add(header.id)
    return { header, events, torn }
  }).filter(Boolean)
}

// Each decision must close exactly one earlier question in this Session. Equal counts alone miss swapped IDs.
export function approvalPairs(events) {
  const seen = new Set()
  const pending = new Set()
  for (const event of events) {
    if (event.type !== 'approval/asked' && event.type !== 'approval/decided') continue
    const { id, outcome } = event.data
    if (typeof id !== 'string' || !id) return false
    if (event.type === 'approval/asked') {
      if (seen.has(id)) return false
      seen.add(id)
      pending.add(id)
    } else if (!pending.delete(id) || !['allowed-once', 'rejected', 'cancelled', 'unavailable'].includes(outcome)) return false
  }
  return !pending.size
}

// The frozen Host writes a preset only for the owner. Delegated sessions record their effective modes instead.
export function workspaceOnly(session) {
  const owner = session.depth === 0
  return (owner || session.depth === 1) && (!owner || session.presets.length > 0)
    && session.presets.every(value => value === 'workspace-write')
    && session.sandboxModes.length > 0 && session.sandboxModes.every(value => value === 'workspace-write')
    && session.approvalPolicies.length > 0 && session.approvalPolicies.every(value => value === (owner ? 'ask' : 'never'))
}

export function readyToSubmit(sessions) {
  return sessions.length === 1 && sessions[0].depth === 0 && workspaceOnly(sessions[0])
    && sessions.every(row => !row.torn && !row.messages && !row.turnsStarted && !row.turnsEnded.length
      && !row.requests.length && !row.approvalsAsked && !row.approvalsDecided && row.titleUsageAvailable)
}

export async function sessionObservations(home) {
  return (await readSessions(home)).map(({ header, events, torn }) => {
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
      presets: events.filter(event => event.type === 'permission/preset').map(event => event.data.preset),
      sandboxModes: events.filter(event => event.type === 'sandbox/mode').map(event => event.data.mode),
      approvalPolicies: events.filter(event => event.type === 'approval/policy').map(event => event.data.policy),
      approvalsPaired: approvalPairs(events),
      approved: events.filter(event => event.type === 'approval/decided' && event.data.outcome === 'allowed-once').length,
      rejected: events.filter(event => event.type === 'approval/decided' && event.data.outcome === 'rejected').length,
      approvalsAsked: events.filter(event => event.type === 'approval/asked').length,
      approvalsDecided: events.filter(event => event.type === 'approval/decided').length,
    }
  })
}
