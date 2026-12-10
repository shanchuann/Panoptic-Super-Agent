import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createProfile, modelSentinel, windows, withHost, withWorkspace } from './host.mjs'
import { sessionObservations } from './observations.mjs'
import { baseline, order } from './protocol.mjs'

const localTemp = join(process.env.LOCALAPPDATA, 'Temp')
const preflight = join(localTemp, 'superagent-m5-preflight')
const resultRoot = join(localTemp, 'superagent-m5-results')
const trialRoot = join(localTemp, 'superagent-m5-trials')
const git = (repo, ...args) => execFileSync('git', ['-c', 'core.longpaths=true', ...args], { cwd: repo, encoding: 'utf8' }).trim()

async function build(repo, output) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(npm_|pnpm_)/i.test(key)))
  const pathKey = Object.keys(env).find(key => /^path$/i.test(key))
  if (pathKey) env[pathKey] = env[pathKey].split(';').filter(part => !/[\\/]node_modules[\\/]\.bin(?:[\\/]|$)/i.test(part)).join(';')
  const timings = {}
  // Only these fixed commands pass through PowerShell; paths are data via cwd.
  for (const [label, command] of [
    ['install', 'pnpm install --frozen-lockfile'], ['build', 'pnpm run build:artifacts'],
  ]) {
    const start = performance.now()
    const log = openSync(join(output, label + '.log'), 'wx')
    try {
      const child = spawn('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command + '; exit $LASTEXITCODE'], {
        cwd: repo, windowsHide: true, stdio: ['ignore', log, log], env,
      })
      const exited = once(child, 'exit')
      const timeout = setTimeout(() => {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          windows('stop-tree', { M5_OWNED_PID: String(child.pid) }).catch(() => { process.exitCode = 1 })
        }
      }, 900_000)
      timeout.unref()
      try {
        const [code] = await exited
        assert.equal(code, 0, label + ' failed; see its local log')
      } finally {
        clearTimeout(timeout)
      }
    } finally {
      closeSync(log)
    }
    timings[label + 'Ms'] = Math.round(performance.now() - start)
    console.log(label + ' completed in ' + timings[label + 'Ms'] + ' ms')
  }
  return timings
}

async function dryRun(source, prepared) {
  const output = prepared ?? mkdtempSync(join(preflight, 'dry-'))
  const repo = join(output, 'repo')
  let prep
  console.log('Dry run evidence: ' + output)
  if (!prepared) {
    git(source, 'worktree', 'add', '--detach', repo, baseline)
    prep = await build(repo, output)
  }
  assert.equal(git(repo, 'rev-parse', 'HEAD'), baseline)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.throws(() => git(repo, 'symbolic-ref', '-q', 'HEAD'))
  const attempt = mkdtempSync(join(output, 'host-check-'))
  const sentinel = await modelSentinel()
  const reports = []
  try {
    for (const arm of ['A', 'B']) {
      const home = join(attempt, 'home-' + arm.toLowerCase())
      const profile = await createProfile(home, arm, { sentinel: sentinel.url })
      const ready = await withHost({ repo, home, arm, profile, dry: true, built: true }, (url, timings) =>
        withWorkspace(repo, arm, url, async page => {
          await page.screenshot({ path: join(output, 'dry-' + arm.toLowerCase() + '.png') })
          return timings
        }))
      const sessions = await sessionObservations(repo, home)
      assert.ok(sessions.length > 0 && sessions.every(session => !session.torn && !session.messages && !session.turnsStarted
        && !session.requests.length && session.titleUsageAvailable))
      assert.equal(sentinel.requests(), 0)
      const report = { arm, ...ready, httpStatus: 200, workspaceRegistered: true, modelRequests: 0, submittedPrompts: 0,
        titleUsageAvailable: true, portReleased: true }
      reports.push(report)
      console.log(JSON.stringify(report))
    }
    assert.equal(git(repo, 'status', '--porcelain'), '')
    writeFileSync(join(output, 'dry-result.json'), JSON.stringify({ mode: 'dry', prep, arms: reports }, null, 2) + '\n')
  } finally {
    await sentinel.close()
  }
}

assert.equal(process.platform, 'win32')
const [mode, arg] = process.argv.slice(2)
if (mode === 'dry' || mode === 'dry-prepared') {
  mkdirSync(preflight, { recursive: true })
  if (mode === 'dry-prepared') {
    assert.match(arg ?? '', /^dry-[0-9a-f]{8}$/)
    await dryRun(process.cwd(), join(preflight, arg))
  } else {
    await dryRun(process.cwd())
  }
} else if (mode === 'plan') {
  console.log(JSON.stringify(order.map(id => ({
    id, repo: join(trialRoot, id), home: join(trialRoot, id + '-home'), results: join(resultRoot, id),
    alreadyExists: existsSync(join(trialRoot, id)) || existsSync(join(resultRoot, id)),
  })), null, 2))
} else {
  throw new Error('Formal trials are disabled. Available modes: dry, dry-prepared, plan.')
}
