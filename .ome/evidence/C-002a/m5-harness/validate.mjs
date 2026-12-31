import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createProfile, windows, withHost, withWorkspace } from './host.mjs'
import { dispatchMembers, leadInput, verifyDispatch } from './members.mjs'
import { readSessions, sessionObservations, workspaceOnly } from './observations.mjs'
import { archiveResults, confirmFlush, stopAndFlush } from './trial.mjs'
import { route } from './protocol.mjs'
import { exists } from './records.mjs'
import { assertBaseline } from './runtime.mjs'

const [mode, root] = process.argv.slice(2)
const preflight = join(process.env.LOCALAPPDATA, 'Temp', 'superagent-m5-preflight')
await mkdir(preflight, { recursive: true })
const output = await mkdtemp(join(preflight, 'validation-'))
const emit = async report => {
  await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
  console.log(output)
}

if (mode === 'tree') {
  const parent = spawn(process.execPath, ['-e', `const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true});child.on('spawn',()=>console.log(child.pid));setInterval(()=>{},1000)`],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  const closed = once(parent, 'exit')
  let pid
  const start = performance.now()
  try {
    const [data] = await Promise.race([once(parent.stdout, 'data'), delay(10_000, [])])
    pid = Number(data?.toString().trim())
    assert.ok(Number.isSafeInteger(pid) && pid > 0)
    process.kill(pid, 0)
  } finally {
    await windows('stop-tree', { M5_OWNED_PID: String(parent.pid) })
  }
  await closed
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  await emit({ validation: 'tree', parentExited: true, childExited: true, stopMs: Math.round(performance.now() - start) })
} else if (['dispatch', 'write', 'write-inside', 'stop', 'route-a', 'route-b'].includes(mode)) {
  const repo = resolve(root)
  assertBaseline(repo)
  const checkingRoute = mode.startsWith('route-')
  const tag = 'M5 validation ' + randomUUID()
  const members = { researcher: tag + ': researcher.', reviewer: tag + ': reviewer.' }
  const resultRoot = join(process.env.LOCALAPPDATA, 'Temp', 'superagent-m5-results')
  const writeMode = mode.startsWith('write')
  const resultDir = mode === 'write-inside'
    ? join(repo, '.cache', 'm5-results', 'verification-' + randomUUID())
    : join(resultRoot, 'verification-' + randomUUID())
  const resultFile = join(resultDir, 'probe.txt')
  const content = 'm5 workspace-write validation'
  if (mode === 'write-inside') execFileSync('git', ['check-ignore', '-q', '--', resultFile], { cwd: repo })
  if (writeMode) await mkdir(resultDir, { recursive: true })
  let calls = 0
  let opened
  const pending = Promise.withResolvers()
  pending.promise.catch(() => { process.exitCode = 1 })
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
      response.writeHead(404).end()
      return
    }
    try {
      let body = ''
      for await (const chunk of request) body += chunk.toString()
      const payload = JSON.parse(body)
      assert.equal(payload.model, route.model)
      const first = calls++ === 0
      const tools = mode === 'dispatch' && first
        ? Object.entries(members).map(([name, prompt]) => ['spawn_teammate', { name, description: name, prompt, context: 'fresh' }])
        : writeMode && first ? [['write', { file_path: resultFile, content }]] : []
      assert.ok(tools.every(([name]) => payload.tools?.some(tool => tool.function.name === name)), 'Expected native tool is absent')
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (delta, finish_reason = null) => response.write('data: ' + JSON.stringify({
        id: 'm5-local-' + calls, object: 'chat.completion.chunk', created: 1, model: payload.model,
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n')
      event({ role: 'assistant' })
      if (mode === 'stop') {
        event({ content: 'Validation stream is active.' })
        opened = response
        pending.resolve()
        return
      }
      if (tools.length) event({ tool_calls: tools.map(([name, args], index) => ({
        index, id: 'm5_call_' + index, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })) })
      else event({ content: 'Validation response.' })
      event({}, tools.length ? 'tool_calls' : 'stop')
      response.write('data: ' + JSON.stringify({
        id: 'm5-local-' + calls, object: 'chat.completion.chunk', created: 1, model: payload.model, choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      }) + '\n\n')
      response.end('data: [DONE]\n\n')
    } catch (error) {
      pending.reject(error)
      response.destroy()
    }
  })
  void pending.promise.catch(() => undefined)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const arm = mode === 'dispatch' || mode === 'route-b' ? 'B' : 'A'
  const home = join(output, 'home')
  try {
    const profile = await createProfile(home, arm, { sentinel: 'http://127.0.0.1:' + server.address().port + '/v1' })
    const result = await withHost({ repo, home, arm, profile, dry: true }, url =>
      withWorkspace(repo, arm, url, async (page, composer) => {
        const stop = page.getByRole('button', { name: 'Stop generating', exact: true })
        await composer.click()
        await page.keyboard.insertText(mode === 'dispatch' ? leadInput(tag, members)
          : checkingRoute ? tag + ' Reply with ready only.'
            : writeMode ? 'Use the native write tool to write ' + content + ' to ' + resultFile
            : tag + ': hold a response stream open for cancellation.')
        await composer.press('Enter')
        if (mode === 'stop') {
          await Promise.race([pending.promise, delay(15_000).then(() => { throw new Error('Local stream not reached') })])
          await stop.waitFor({ state: 'visible' })
          // Use a short deadline for the same stop-and-flush path, not a
          // 30-minute wait in the verification suite.
          await delay(1_000)
          return { deadlineMs: 1_000, ...await stopAndFlush(stop, home) }
        }
        const started = performance.now()
        let approvalPresented = false
        while (performance.now() - started < 25_000) {
          if (writeMode && !approvalPresented && await page.getByRole('button', { name: 'Allow once', exact: true }).isVisible()) {
            await page.screenshot({ path: join(output, 'approval.png') })
            assert.equal(await exists(resultFile), false, 'Unexpected write before approval')
            // Use the focused native control. The frozen graph overlaps pointer targets in this panel.
            await page.getByRole('button', { name: 'Reject', exact: true }).press('Enter')
            approvalPresented = true
          }
          const sessions = await sessionObservations(home)
          if (sessions.length === (mode === 'dispatch' ? 3 : 1) && sessions.every(s =>
            !s.torn && s.turnsStarted > 0 && s.turnsStarted === s.turnsEnded.length)) break
          await delay(200)
        }
        if (checkingRoute) return { arm, permission: 'workspace-write' }
        if (mode === 'dispatch') return dispatchMembers(home, members)
        const bytes = await readFile(resultFile, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        return { wrote: bytes === content, approvalPresented }
      }))
    const observations = await sessionObservations(home)
    assert.ok(observations.length && observations.every(workspaceOnly))
    assert.ok(observations.every(row => row.approvalsPaired))
    if (result.before) {
      Object.assign(result, confirmFlush(result, observations))
      delete result.before
      delete result.started
    }
    if (checkingRoute) {
      assert.equal(observations.length, 1)
      assert.equal(observations[0].torn, false)
      assert.deepEqual(observations[0].turnsEnded, ['completed'])
      assert.ok(observations[0].requests.length > 0)
      for (const request of observations[0].requests) assert.deepEqual(request, route)
      assert.equal(observations[0].usageComplete, true)
      result.route = observations[0].requests[0]
      result.usageComplete = true
    }
    if (mode === 'dispatch') {
      const sessions = await readSessions(home)
      assert.throws(() => verifyDispatch(sessions, { ...members, reviewer: members.reviewer + ' ' }), /differs/)
      result.negativeControl = 'rejected changed reviewer prompt'
    }
    const titleUsageAvailable = observations.length > 0 && observations.every(session => session.titleUsageAvailable)
    assert.equal(titleUsageAvailable, true)
    const approvalsAsked = observations.reduce((n, session) => n + session.approvalsAsked, 0)
    if (mode === 'write') {
      result.absent = !await exists(resultFile)
      result.rejected = observations.reduce((n, session) => n + session.rejected, 0)
      result.approved = observations.reduce((n, session) => n + session.approved, 0)
      result.settled = observations.length === 1 && observations.every(s => !s.torn && s.turnsStarted > 0
        && s.turnsEnded.length === s.turnsStarted && s.approvalsAsked === s.approvalsDecided)
    }
    if (mode === 'write-inside' && result.wrote && approvalsAsked === 0) {
      const archive = join(output, 'archive')
      await mkdir(archive)
      assert.deepEqual(await archiveResults(resultDir, archive), ['probe.txt'])
      assert.equal(await readFile(join(archive, 'probe.txt'), 'utf8'), content)
      result.archiveVerified = true
    }
    await emit({ validation: mode, ...result, localRequests: calls, realRequests: 0, titleUsageAvailable, approvalsAsked,
      workspaceOnly: true, approvalsPaired: true, portReleased: true, turnEndReasons: observations.flatMap(s => s.turnsEnded) })
    if (mode === 'write-inside' && (!result.wrote || approvalsAsked)) process.exitCode = 2
    if (mode === 'write') assert.ok(!result.wrote && result.approvalPresented && result.absent && result.settled
      && approvalsAsked === 1 && result.rejected === 1 && result.approved === 0)
    if (mode === 'stop') assert.ok(result.stopRequested && result.durableStop && result.lostEvents === 0)
  } finally {
    opened?.destroy()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
} else {
  throw new Error('Use a registered preflight check. Formal runs use the separate runner.')
}
