/** A formal attempt owns a new checkout, isolated Host, independent Session journals and a single send. */
import assert from 'node:assert/strict'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createProfile, withHost, withWorkspace } from './host.mjs'
import { readSessions, readyToSubmit, sessionObservations, workspaceOnly } from './observations.mjs'
import { baseline, limitMs, order, prompts, route } from './protocol.mjs'
import { leadInput, verifyDispatch } from './members.mjs'
import { assessSessions, auditPatch, deliverables } from './assessment.mjs'
import { assertBaseline, build, git, makeCheckout } from './runtime.mjs'
import { configuration, directory, exists, hash, json, record, regular, safeText, save, seal } from './records.mjs'

const stamp = () => new Date().toISOString()

export function trialPaths(root, id) {
  assert.ok(order.includes(id))
  const temp = join(process.env.LOCALAPPDATA, 'Temp')
  const repo = join(temp, 'superagent-m5-trials', id)
  const results = join(temp, 'superagent-m5-results', id)
  return { repo, results, home: repo + '-home', evidence: join(root, id), workspaceResults: join(repo, '.cache', 'm5-results') }
}

function question(id, workspaceResults) {
  const frozen = prompts(id, workspaceResults)
  return { lead: id.endsWith('-A') ? frozen.lead : leadInput(frozen.lead, frozen.members), members: frozen.members }
}

export async function monitor({ page, send, home, count, host, signal, duration, start }) {
  if (signal.aborted || performance.now() - start >= duration) {
    return { outcome: signal.aborted ? 'cancelled' : 'timeout', wallMs: Math.round(performance.now() - start), endedAt: stamp() }
  }
  const timer = new AbortController()
  const cancelled = AbortSignal.any([signal, timer.signal])
  const stop = page.getByRole('button', { name: 'Stop generating', exact: true })
  const waiting = (async () => {
    cancelled.throwIfAborted()
    await send.click()
    await waitForSessions(home, count, cancelled)
    return 'ended'
  })()
  const deadline = delay(Math.max(0, duration - (performance.now() - start)), 'timeout', { signal: cancelled, ref: false })
  let outcome
  try {
    outcome = await Promise.race([waiting, host.exited.then(() => 'host-exit'), deadline])
    if (signal.aborted) outcome = 'cancelled'
    if (performance.now() - start >= duration) outcome = 'timeout'
  } catch {
    outcome = signal.aborted ? 'cancelled' : 'request-unknown'
  } finally {
    timer.abort()
  }
  const result = { outcome, wallMs: Math.round(performance.now() - start), endedAt: stamp() }
  if (outcome !== 'ended' && outcome !== 'host-exit') {
    try {
      result.stop = await stopAndFlush(stop, home)
    } catch {
      result.stop = { durableStop: false }
    }
  }
  return result
}

export async function executeTrial({ root, id, attempt, credentialSource, signal, receipt, config }) {
  const paths = trialPaths(root, id)
  const { repo, home, results, evidence, workspaceResults } = paths
  const arm = id.at(-1)
  for (const path of [repo, home, results, evidence]) assert.ok(!await exists(path), 'A trial path already exists')
  await mkdir(evidence)
  const setup = { id, ...config, receipt, preparedAt: stamp() }
  await record(join(evidence, 'preparing.json'), setup)
  makeCheckout(repo)
  const preparation = await build(repo, attempt, signal)
  assertBaseline(repo)
  git(repo, 'check-ignore', '-q', '--', '.cache/m5-results/probe.txt')
  await mkdir(workspaceResults, { recursive: true })
  await directory(workspaceResults)
  await mkdir(join(results, '..'), { recursive: true })
  await directory(join(results, '..'))
  await mkdir(results)
  const frozen = question(id, workspaceResults)
  await record(join(evidence, 'frozen-prompts.json'), {
    lead: frozen.lead, ...(arm === 'B' ? { members: frozen.members } : {}),
  })
  const profile = await createProfile(home, arm, { credentialSource })
  await record(join(evidence, 'build.json'), { preparation, node: process.version,
    lock: hash(await regular(join(repo, 'pnpm-lock.yaml'))),
    installLog: hash(await regular(join(attempt, 'install.log'), 64 * 1024 * 1024)),
    buildLog: hash(await regular(join(attempt, 'build.log'), 64 * 1024 * 1024)) })
  let started
  let outcome
  try {
    await withHost({ repo, home, arm, profile, dry: false, signal }, (url, timings, host) =>
      withWorkspace(repo, arm, url, async (page, composer, registration) => {
        const send = page.getByRole('button', { name: 'Send message', exact: true })
        await composer.click()
        await page.keyboard.insertText(frozen.lead)
        await send.waitFor({ state: 'visible' })
        assert.ok(await send.isEnabled())
        assertBaseline(repo)
        const sessions = await sessionObservations(home)
        assert.ok(readyToSubmit(sessions), 'Expected a fresh workspace-write session with approval enabled')
        signal.throwIfAborted()
        assert.deepEqual(await configuration(), config, 'Runner changed while starting the Host')
        const claim = { ...setup, startedAt: stamp(), ...timings, ...registration, preparation, profile,
          permission: 'workspace-write', leadHash: hash(frozen.lead) }
        // Persist the claim before the only send. A crash here can never lead to automatic resubmission.
        await record(join(evidence, 'started.json'), claim)
        started = claim
        host.monitorCancellation()
        outcome = await monitor({ page, send, home, count: arm === 'B' ? 3 : 1, host, signal, duration: limitMs, start: performance.now() })
      }, { interactive: true }))
  } catch (error) {
    if (!started) throw error
    outcome = { ...outcome, outcome: signal.aborted ? 'cancelled' : 'host-failure', endedAt: stamp() }
  }
  if (outcome?.stop?.before) {
    try {
      outcome.stop = confirmFlush(outcome.stop, await sessionObservations(home))
    } catch {
      outcome.stop = { durableStop: false, lostEvents: null }
    }
  }
  return finalize(root, id, outcome)
}

export async function finalize(root, id, outcome) {
  const { repo, home, results, evidence, workspaceResults } = trialPaths(root, id)
  const arm = id.at(-1)
  const task = id.slice(0, 2)
  const started = await json(join(evidence, 'started.json'))
  assert.equal(started.id, id)
  assert.equal(started.baseline, baseline)
  assert.deepEqual(started.route, route)
  const frozen = question(id, workspaceResults)
  assert.equal(started.leadHash, hash(frozen.lead))
  const problems = []
  const state = { ...started, ...outcome, endedAt: outcome?.endedAt ?? stamp(), wallMs: outcome?.wallMs ?? null,
    outcome: outcome?.outcome ?? 'interrupted', failed: true, invalidProtocol: false, problems }
  if (state.outcome !== 'ended') problems.push(state.outcome)
  if (!Number.isSafeInteger(state.wallMs) || state.wallMs < 0 || state.wallMs >= limitMs) problems.push('time')
  if (!await exists(join(evidence, 'ended.json'))) await record(join(evidence, 'ended.json'), { endedAt: state.endedAt })
  try {
    const sessions = await sessionObservations(home)
    const metrics = assessSessions(sessions, arm)
    state.sessions = sessions
    problems.push(...metrics.problems)
    state.invalidProtocol = metrics.mismatch
    state.tokenTotals = metrics.tokenTotals
    state.approvals = metrics.approvals
    state.rejections = metrics.rejections
    state.approvalsAsked = metrics.approvalsAsked
    state.approvalsDecided = metrics.approvalsDecided
    const journals = await readSessions(home)
    const lead = journals.find(item => item.header.delegationDepth === 0)
    const first = lead?.events.find(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (first?.data.content.length !== 1 || first.data.content[0].type !== 'text'
      || first.data.content[0].text !== frozen.lead) problems.push('lead-input')
    if (arm === 'B') state.dispatch = verifyDispatch(journals, frozen.members)
    else if (lead?.events.some(event => event.type === 'tool/call' && event.data.name === 'spawn_teammate')) problems.push('unexpected-team')
  } catch {
    problems.push('session-or-dispatch-evidence')
  }
  let patch = ''
  try {
    const audit = await auditPatch(repo, task)
    problems.push(...audit.problems)
    state.changes = audit.changes
    state.rejected = audit.rejected
    patch = audit.patch
  } catch {
    problems.push('patch-unavailable')
  }
  await saveOrVerify(join(evidence, 'final.patch'), Buffer.from(patch))
  try {
    state.archivedFiles = await archiveResults(workspaceResults, results, true)
    const artifactHashes = {}
    for (const file of state.archivedFiles) {
      const data = await regular(join(results, file))
      await saveOrVerify(join(evidence, 'result--' + file), data)
      artifactHashes[file] = hash(data)
    }
    state.artifacts = artifactHashes
    if (deliverables[task].some(file => !state.archivedFiles.includes(file))) problems.push('missing-deliverables')
  } catch {
    problems.push('artifact-unavailable')
  }
  const notes = (await readdir(evidence)).filter(name => /^intervention-[a-f0-9-]+\.json$/.test(name))
  const entries = await Promise.all(notes.map(name => json(join(evidence, name))))
  state.manual = Object.fromEntries(['approval', 'takeover', 'clarification', 'rescue'].map(kind =>
    [kind, entries.filter(row => row.kind === kind).length]))
  const counted = !problems.includes('approval-pairs') && Number.isSafeInteger(state.approvals) && Number.isSafeInteger(state.rejections)
    && state.approvalsAsked === state.approvalsDecided
  state.interventions = counted ? Math.max(state.manual.approval, state.approvals + state.rejections)
    + state.manual.takeover + state.manual.clarification + state.manual.rescue : null
  if (!counted) problems.push('approval-evidence')
  state.failed = problems.length > 0
  await record(join(evidence, 'observation.json'), state)
  await record(join(evidence, 'seal.json'), await seal(evidence))
  return state
}

async function saveOrVerify(path, data) {
  if (!await exists(path)) await save(path, data)
  else assert.equal(hash(await regular(path, 64 * 1024 * 1024)), hash(data), 'Inconsistent interrupted evidence')
}

export async function archiveResults(source, destination, recovering = false) {
  await directory(join(source, '..'))
  await directory(source)
  await directory(destination)
  const files = await readdir(source, { withFileTypes: true })
  for (const f of files) {
    assert.ok(f.isFile() && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(md|txt|log)$/.test(f.name), 'Unexpected result entry')
    const data = await regular(join(source, f.name))
    const content = new TextDecoder('utf-8', { fatal: true }).decode(data)
    assert.ok(content.trim() && !content.includes('\0') && safeText(content) === content, 'Invalid or sensitive result')
    if (recovering) await saveOrVerify(join(destination, f.name), data)
    else await save(join(destination, f.name), data)
  }
  return files.map(file => file.name).sort()
}

export async function waitForSessions(home, count, signal) {
  for (;;) {
    signal.throwIfAborted()
    const sessions = await sessionObservations(home)
    if (sessions.some(s => (s.turnsStarted > 0 && !workspaceOnly(s))
      || s.requests.some(header => Object.keys(route).some(key => header[key] !== route[key])))) {
      throw new Error('Trial parameters no longer match the frozen route')
    }
    if (sessions.length > count) throw new Error('Unexpected Session')
    if (sessions.length === count && sessions.every(s => !s.torn && s.turnsStarted > 0
      && s.turnsStarted === s.turnsEnded.length)) return sessions
    await delay(200, undefined, { signal })
  }
}

export async function stopAndFlush(stop, home) {
  const started = performance.now()
  const before = await sessionObservations(home)
  let stopRequested = false
  let durableStop = false
  try {
    if (await stop.isVisible()) {
      await stop.click({ timeout: 2_000 })
      stopRequested = true
    }
    const ended = await waitForSessions(home, before.length, AbortSignal.timeout(8_000))
    durableStop = stopRequested && ended.some(session => session.turnsEnded.at(-1) === 'aborted')
  } catch (error) {
    if (error.code !== 'ABORT_ERR') throw error
  }
  return { stopRequested, durableStop, before, started }
}

// The page and its WebSocket must be closed before the Host. Verify the journals after process exit.
export function confirmFlush({ stopRequested, durableStop, before, started }, after) {
  const lostEvents = before.reduce((count, session) => {
    const remaining = new Set(after.find(s => s.id === session.id)?.eventSeqs)
    return count + session.eventSeqs.filter(seq => !remaining.has(seq)).length
  }, 0)
  const persisted = durableStop && !lostEvents && after.length === before.length && after.every(s =>
    !s.torn && s.turnsStarted === s.turnsEnded.length) && after.some(s => s.turnsEnded.at(-1) === 'aborted')
  return { stopRequested, durableStop: persisted, lostEvents, stopMs: Math.round(performance.now() - started) }
}
