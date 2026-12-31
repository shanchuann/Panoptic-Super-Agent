/** Generate a local, content-free readiness receipt. This path cannot call the configured provider. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createProfile, modelSentinel, withHost, withWorkspace } from './host.mjs'
import { readyToSubmit, sessionObservations } from './observations.mjs'
import { assertBaseline, build, git, makeCheckout, source, windows } from './runtime.mjs'
import { configuration, directory, hash, json, record, regular, save } from './records.mjs'
import { baseline, protocolHash, registration, route } from './protocol.mjs'

const checks = ['tree', 'route-a', 'route-b', 'dispatch', 'write-inside', 'write', 'stop']
const script = fileURLToPath(new URL('./validate.mjs', import.meta.url))

export async function verifyRegistration() {
  const path = '.ome/evidence/C-002a/M5-preregistration.md'
  assert.equal(hash(git(source, 'show', registration + ':' + path).replaceAll('\r\n', '\n')), protocolHash)
  git(source, 'cat-file', '-e', baseline + '^{commit}')
  const lock = git(source, 'show', baseline + ':pnpm-lock.yaml')
  const cli = JSON.parse(git(source, 'show', baseline + ':package.json'))
  const pm = JSON.parse(await readFile(join(source, 'node_modules', 'pnpm', 'package.json'), 'utf8'))
  assert.equal(cli.packageManager, 'pnpm@' + pm.version)
  return { ...await configuration(), lock: hash(lock), node: process.version, pnpm: pm.version, platform: process.platform, arch: process.arch }
}

async function checkOnce(mode, repo, output, signal) {
  signal.throwIfAborted()
  const child = spawn(process.execPath, ['--import', 'tsx/esm', script, mode, repo], {
    cwd: source, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', data => { stdout = (stdout + data).slice(-16384) })
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-8192) })
  const stop = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
  let cleanup
  const shutdown = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      cleanup = windows('stop-tree', { M5_OWNED_PID: String(child.pid) }).catch(() => { process.exitCode = 1 })
    }
  }
  stop.addEventListener('abort', shutdown, { once: true })
  try {
    const [exit] = await once(child, 'close')
    await cleanup
    stop.throwIfAborted()
    if (exit !== 0) {
      const diagnostic = stderr.replace(/https?:\/\/[^\s]+/g, '[private URL]').replace(/(token|key|secret)=\S+/gi, '[private]')
      await save(join(output, mode + '.failure.log'), diagnostic)
      throw new Error('Loopback preflight failed for ' + mode)
    }
    const result = JSON.parse(stdout.split(/\r?\n/).find(line => line.startsWith('{"validation":')))
    assert.equal(result.validation, mode)
    await record(join(output, mode + '.json'), result)
    console.log('Local check passed: ' + mode)
    return result
  } finally {
    stop.removeEventListener('abort', shutdown)
  }
}

export function assertArms(arms) {
  assert.deepEqual(arms.map(row => row.arm), ['A', 'B'])
  for (const row of arms) {
    assert.ok(row.httpStatus === 200 && row.workspaceRegistered === true && row.modelRequests === 0
      && row.submittedPrompts === 0 && row.workspaceOnly === true && row.titleUsageAvailable === true && row.portReleased === true)
    assert.ok(Number.isSafeInteger(row.startupMs) && row.startupMs >= 0
      && Number.isSafeInteger(row.registrationMs) && row.registrationMs >= 0)
  }
}

export function assertReady(results) {
  assert.deepEqual(results.map(row => row.validation), checks)
  const [tree, a, b, dispatch, write, outside, stop] = results
  assert.ok(tree.parentExited === true && tree.childExited === true)
  for (const check of results.slice(1)) {
    assert.ok(check.realRequests === 0 && Number.isSafeInteger(check.localRequests) && check.localRequests > 0
      && check.portReleased === true && check.titleUsageAvailable === true)
    assert.equal(check.workspaceOnly, true)
    assert.equal(check.approvalsPaired, true)
    assert.equal(check.approvalsAsked, check === outside ? 1 : 0)
    if (check === stop) assert.deepEqual(check.turnEndReasons, ['aborted'])
    else {
      assert.ok(check.turnEndReasons.length >= (check === dispatch ? 3 : 1))
      assert.ok(check.turnEndReasons.every(reason => reason === 'completed'))
    }
  }
  for (const [check, arm] of [[a, 'A'], [b, 'B']]) {
    assert.equal(check.arm, arm)
    assert.equal(check.permission, 'workspace-write')
    assert.deepEqual(check.route, route)
    assert.equal(check.usageComplete, true)
  }
  assert.equal(dispatch.exact, true)
  assert.equal(dispatch.negativeControl, 'rejected changed reviewer prompt')
  assert.deepEqual(dispatch.members, ['researcher', 'reviewer'])
  assert.ok(write.wrote === true && write.archiveVerified === true)
  assert.ok(outside.approvalPresented === true && outside.rejected === 1 && outside.approved === 0
    && outside.wrote === false && outside.absent === true && outside.settled === true)
  assert.ok(stop.stopRequested === true && stop.durableStop === true && stop.lostEvents === 0)
}

export async function verifyReceipt(file) {
  const bytes = await regular(file)
  const receipt = JSON.parse(bytes.toString('utf8'))
  assert.equal(receipt.mode, 'loopback-preflight')
  assert.deepEqual(receipt.configuration, await verifyRegistration())
  assertArms(receipt.arms)
  assertReady(receipt.checks)
  return hash(bytes)
}

export async function prepare({ prepared, validate, signal }) {
  const root = join(process.env.LOCALAPPDATA, 'Temp', 'superagent-m5-preflight')
  await mkdir(root, { recursive: true })
  const config = await verifyRegistration()
  if (prepared) assert.match(prepared, /^dry-[A-Za-z0-9]{6,8}$/)
  const output = prepared ? await directory(join(root, prepared)) : await mkdtemp(join(root, 'dry-'))
  const repo = join(output, 'repo')
  console.log('Local preflight directory ' + output)
  if (!prepared) {
    makeCheckout(repo)
    const preparation = await build(repo, output, signal)
    await record(join(output, 'preparation.json'), { ...preparation, lock: config.lock, baseline })
  }
  const preparation = await json(join(output, 'preparation.json'))
  assert.ok(preparation.baseline === baseline && preparation.lock === config.lock
    && Number.isSafeInteger(preparation.installMs) && preparation.installMs > 0
    && Number.isSafeInteger(preparation.buildMs) && preparation.buildMs > 0, 'Missing or stale baseline build')
  await directory(repo)
  assertBaseline(repo)
  assert.equal(hash(await regular(join(repo, 'pnpm-lock.yaml'))), config.lock)
  const attempt = await mkdtemp(join(output, 'checks-'))
  const sentinel = await modelSentinel()
  const arms = []
  try {
    for (const arm of ['A', 'B']) {
      const home = join(attempt, 'home-' + arm.toLowerCase())
      const profile = await createProfile(home, arm, { sentinel: sentinel.url })
      const ready = await withHost({ repo, home, arm, profile, dry: true, signal }, (url, timings) =>
        withWorkspace(repo, arm, url, async (page, _composer, registration) => {
          await page.screenshot({ path: join(attempt, 'dry-' + arm.toLowerCase() + '.png') })
          return { ...timings, ...registration }
        }))
      const sessions = await sessionObservations(home)
      assert.ok(readyToSubmit(sessions))
      assert.equal(sentinel.requests(), 0)
      arms.push({ arm, ...ready, httpStatus: 200, workspaceRegistered: true, modelRequests: 0,
        submittedPrompts: 0, workspaceOnly: true, titleUsageAvailable: true, portReleased: true })
    }
    assertArms(arms)
    await record(join(attempt, 'dry-result.json'), { mode: 'dry', arms })
  } finally {
    await sentinel.close()
  }
  assertBaseline(repo)
  if (validate) {
    const results = []
    for (const mode of checks) results.push(await checkOnce(mode, repo, attempt, signal))
    assertReady(results)
    assertBaseline(repo)
    const file = join(attempt, 'readiness.json')
    await record(file, { mode: 'loopback-preflight', at: new Date().toISOString(), configuration: config, arms, checks: results })
    await verifyReceipt(file)
    console.log('Local readiness receipt ' + file)
  } else console.log('Dry run evidence ' + attempt)
}
