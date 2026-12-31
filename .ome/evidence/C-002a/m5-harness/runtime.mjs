/** Offline, detached preparations. The control checkout never becomes an agent workspace. */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseline } from './protocol.mjs'

export const source = fileURLToPath(new URL('../../../../', import.meta.url))
export const pnpm = join(source, 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
const allowed = /^(path|pathext|systemroot|windir|comspec|programdata|programfiles.*|systemdrive|public|number_of_processors|processor_architecture|os|psmodulepath)$/i

export function git(repo, ...args) {
  return execFileSync('git', ['-c', 'core.longpaths=true', ...args], {
    cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))),
      GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
  })
}

export function assertBaseline(repo) {
  assert.equal(git(repo, 'rev-parse', 'HEAD').trim(), baseline)
  assert.equal(git(repo, 'status', '--porcelain', '-uall').trim(), '')
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'HEAD')
  assert.ok(!existsSync(join(repo, '.env')), 'Unexpected environment overlay')
}

export function makeCheckout(repo) {
  assert.ok(!existsSync(repo), 'Refusing an existing checkout')
  git(source, 'cat-file', '-e', baseline + '^{commit}')
  mkdirSync(dirname(repo), { recursive: true })
  // A private object database also confines worktree-local hooks and config writes.
  git(source, 'init', '--quiet', '--', repo)
  git(repo, 'fetch', '--quiet', '--no-tags', '--depth=1', '--', source, baseline)
  git(repo, 'checkout', '--detach', '--quiet', baseline)
  assertBaseline(repo)
}

export function isolated(home, offline = true) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)))
  const pathKey = Object.keys(env).find(key => /^path$/i.test(key))
  if (pathKey) env[pathKey] = [dirname(process.execPath), ...env[pathKey].split(';')
    .filter(entry => !/[\\/]node_modules[\\/]\.bin(?:[\\/]|$)/i.test(entry))].join(';')
  if (offline) env.NODE_OPTIONS = '--require=' + JSON.stringify(fileURLToPath(new URL('./loopback.cjs', import.meta.url)).replaceAll('\\', '/'))
  const profile = join(home, 'user')
  const local = join(profile, 'AppData', 'Local')
  const roaming = join(profile, 'AppData', 'Roaming')
  const temp = join(local, 'Temp')
  for (const path of [temp, roaming]) mkdirSync(path, { recursive: true })
  return { ...env, HOME: profile, USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp,
    PCS_HOME: home, DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'), GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1', npm_config_offline: 'true', pnpm_config_offline: 'true',
    npm_config_audit: 'false', pnpm_config_manage_package_manager_versions: 'false', CI: 'true',
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', DSH_GATE_CONCURRENCY: '1' }
}

export async function windows(action, extra) {
  assert.equal(action, 'stop-tree')
  const helper = fileURLToPath(new URL('./windows.ps1', import.meta.url))
  const child = spawn('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', helper, '-Action', action], {
    windowsHide: true, stdio: 'ignore', env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))), ...extra },
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, 'Windows process cleanup failed')
}

export async function build(repo, output, signal) {
  const env = isolated(join(output, 'build-home'))
  const manifest = JSON.parse(readFileSync(join(source, 'node_modules', '.modules.yaml'), 'utf8'))
  assert.equal(basename(manifest.storeDir), 'v11')
  env.pnpm_config_store_dir = dirname(manifest.storeDir)
  env.npm_config_store_dir = dirname(manifest.storeDir)
  // pnpm verifies frozen resolutions against its metadata cache independently of the package store.
  const cache = join(dirname(dirname(dirname(manifest.storeDir))), 'pnpm-cache')
  if (existsSync(join(cache, 'v12'))) {
    env.pnpm_config_cache_dir = cache
    env.npm_config_cache_dir = cache
  }
  const timings = {}
  for (const [label, args] of [['install', ['install', '--frozen-lockfile']], ['build', ['run', 'build:artifacts']]]) {
    signal?.throwIfAborted()
    const start = performance.now()
    const log = openSync(join(output, label + '.log'), 'wx')
    try {
      const child = spawn(process.execPath, [pnpm, ...args], { cwd: repo, windowsHide: true, stdio: ['ignore', log, log], env })
      const stop = AbortSignal.any([AbortSignal.timeout(900_000), ...(signal ? [signal] : [])])
      let cleanup
      const cancel = () => {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          cleanup = windows('stop-tree', { M5_OWNED_PID: String(child.pid) }).catch(() => false)
        }
      }
      stop.addEventListener('abort', cancel, { once: true })
      try {
        const [code] = await once(child, 'exit')
        assert.notEqual(await cleanup, false)
        stop.throwIfAborted()
        assert.equal(code, 0, label + ' failed, check its local log')
      } finally {
        stop.removeEventListener('abort', cancel)
      }
    } finally {
      closeSync(log)
    }
    timings[label + 'Ms'] = Math.round(performance.now() - start)
  }
  assertBaseline(repo)
  return timings
}
