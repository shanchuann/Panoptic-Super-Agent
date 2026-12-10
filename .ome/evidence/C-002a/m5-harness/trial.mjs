import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createProfile, withHost, withWorkspace } from './host.mjs'
import { sessionObservations } from './observations.mjs'
import { baseline, order, prompts } from './protocol.mjs'
import { leadInput, dispatchMembers } from './members.mjs'

const limitMs = 30 * 60_000
const route = { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' }

/**
 * Draft formal trial driver. The CLI intentionally cannot call it until the
 * member dispatch, output permissions, and stop/usage checks have been verified.
 */
async function executeTrial({ source, id, repo, home, results, evidence, credentialSource, build }) {
  assert.ok(order.includes(id))
  const arm = id.at(-1)
  assert.equal(results, join(process.env.LOCALAPPDATA, 'Temp', 'superagent-m5-results', id))
  assert.equal(repo, join(process.env.LOCALAPPDATA, 'Temp', 'superagent-m5-trials', id))
  assert.equal(home, repo + '-home')
  await mkdir(evidence, { recursive: false })
  await writeFile(join(evidence, 'interventions.json'), '[]\n', { flag: 'wx' })
  await mkdir(results)
  const git = (cwd, args) => execFileSync('git', ['-c', 'core.longpaths=true', ...args], { cwd, encoding: 'utf8' })
  git(source, ['worktree', 'add', '--detach', repo, baseline])
  const preparation = await build(repo, evidence)
  assert.equal(git(repo, ['rev-parse', 'HEAD']).trim(), baseline)
  assert.equal(git(repo, ['status', '--porcelain', '-uall']).trim(), '')
  const workspaceResults = join(repo, '.cache', 'm5-results')
  git(repo, ['check-ignore', '-q', '--', join(workspaceResults, 'probe.txt')])
  await mkdir(workspaceResults, { recursive: true })
  const frozen = prompts(id, workspaceResults)
  await writeFile(join(evidence, 'frozen-prompts.json'), JSON.stringify({ lead: frozen.lead,
    ...(arm === 'B' ? { members: frozen.members } : {}) }, null, 2))
  const profile = await createProfile(home, arm, { credentialSource })
  const state = { id, baseline, route, preparation, startedAt: null, endedAt: null, timedOut: false, failed: false }
  try {
    await withHost({ repo, home, arm, profile, dry: false }, (url, timings, host) =>
      withWorkspace(repo, arm, url, async (page, composer) => {
        state.startupMs = timings.startupMs
        // Fill only the frozen Lead input. The formal launch must first have a
        // verified, protocol-preserving way of delivering the B member inputs.
        await composer.click()
        await page.keyboard.insertText(arm === 'B' ? leadInput(frozen.lead, frozen.members) : frozen.lead)
        const send = page.getByRole('button', { name: 'Send message', exact: true })
        const stop = page.getByRole('button', { name: 'Stop generating', exact: true })
        const timer = new AbortController()
        const monotonicStart = performance.now()
        state.startedAt = new Date().toISOString()
        await writeFile(join(evidence, 'started.json'), JSON.stringify({ id, startedAt: state.startedAt }), { flag: 'wx' })
        try {
          const monitored = (async () => {
            await send.click()
            await waitForSessions(repo, home, arm === 'B' ? 3 : 1, timer.signal)
            return 'ended'
          })()
          const outcome = await Promise.race([
            monitored,
            host.exited.then(() => 'host-exit'),
            delay(Math.max(0, limitMs - (performance.now() - monotonicStart)), 'timeout',
              { signal: timer.signal, ref: false }),
          ])
          state.timedOut = outcome === 'timeout'
          state.failed = outcome !== 'ended'
          state.outcome = outcome
        } finally {
          timer.abort()
          state.wallMs = Math.round(performance.now() - monotonicStart)
          state.endedAt = new Date().toISOString()
        }
        if (state.timedOut) state.stop = await stopAndFlush(stop, repo, home, host)
      }))
  } catch (error) {
    state.failed = true
    state.failureClass = error instanceof Error ? error.name : 'unknown'
  }
  try {
    if (arm === 'B') state.dispatch = await dispatchMembers(repo, home, frozen.members)
    const sessions = await sessionObservations(repo, home)
    state.sessions = sessions
    state.failed ||= sessions.length !== (arm === 'B' ? 3 : 1) || sessions.some(session =>
      session.torn || !session.usageComplete || session.turnsStarted !== session.turnsEnded.length
      || session.turnsEnded.some(reason => reason !== 'completed')
      || !session.requests.length || session.requests.some(record => Object.keys(route).some(key => record[key] !== route[key])))
    state.approvals = sessions.reduce((n, session) => n + session.approvalsAsked, 0)
    state.tokenTotals = Object.fromEntries(['totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
      .map(key => {
        const values = sessions.flatMap(session => session.usage.map(usage => usage[key]))
        return [key, values.length && values.every(Number.isSafeInteger) ? values.reduce((a, b) => a + b, 0) : null]
      }))
    // A title request is recorded separately; the canonical title event has
    // no provider usage. Keep that gap explicit and never estimate it.
    state.titleUsageAvailable = sessions.every(s => s.titleUsageAvailable)
    state.failed ||= !state.titleUsageAvailable
  } catch (error) {
    state.failed = true
    state.observationFailure = error instanceof Error ? error.name : 'unknown'
  }
  const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  state.untracked = untracked
  // Record new files separately; never modify the real index to capture them.
  const diff = git(repo, ['diff', '--binary', '--no-ext-diff', 'HEAD', '--'])
  const additions = untracked.map(path => {
    try {
      return git(repo, ['diff', '--binary', '--no-ext-diff', '--no-index', '--', '/dev/null', path])
    } catch (error) {
      if (error.status === 1 && typeof error.stdout === 'string') return error.stdout
      throw error
    }
  })
  await writeFile(join(evidence, 'final.patch'), diff + additions.join(''))
  try {
    state.archivedFiles = await archiveResults(workspaceResults, results)
  } catch (error) {
    state.failed = true
    state.archiveFailure = error instanceof Error ? error.name : 'unknown'
  }
  const interventions = await readFile(join(evidence, 'interventions.json'), 'utf8').then(JSON.parse, error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  state.interventions = Array.isArray(interventions) ? interventions.length : null
  state.failed ||= state.interventions === null
  await writeFile(join(evidence, 'observation.json'), JSON.stringify(state, null, 2) + '\n')
  return state
}

export async function archiveResults(source, destination) {
  const info = await lstat(source)
  const parent = await lstat(join(source, '..'))
  assert.ok(info.isDirectory() && !info.isSymbolicLink() && parent.isDirectory() && !parent.isSymbolicLink(),
    'Expected physical result directories')
  const files = await readdir(source, { withFileTypes: true })
  for (const file of files) assert.ok(file.isFile() && /^[a-zA-Z0-9_.-]+\.(md|txt|log)$/.test(file.name), 'Unexpected result entry')
  for (const file of files) await copyFile(join(source, file.name), join(destination, file.name), 1)
  return files.map(file => file.name)
}

export async function waitForSessions(repo, home, count, signal) {
  for (;;) {
    signal.throwIfAborted()
    const sessions = await sessionObservations(repo, home)
    if (sessions.length === count && sessions.every(s => !s.torn && s.turnsStarted > 0
      && s.turnsStarted === s.turnsEnded.length)) return sessions
    await delay(200, undefined, { signal })
  }
}

export async function stopAndFlush(stop, repo, home, host) {
  const started = performance.now()
  const before = await sessionObservations(repo, home)
  let stopRequested = false
  let durableStop = false
  try {
    if (await stop.isVisible()) {
      await stop.click({ timeout: 2_000 })
      stopRequested = true
    }
    await waitForSessions(repo, home, before.length, AbortSignal.timeout(8_000))
    durableStop = true
  } catch (error) {
    if (error.code !== 'ABORT_ERR') throw error
  } finally {
    await host.stop()
  }
  const after = await sessionObservations(repo, home)
  const lostEvents = before.reduce((count, session) => {
    const remaining = new Set(after.find(s => s.id === session.id)?.eventSeqs)
    return count + session.eventSeqs.filter(seq => !remaining.has(seq)).length
  }, 0)
  return { stopRequested, durableStop, lostEvents, stopMs: Math.round(performance.now() - started) }
}
