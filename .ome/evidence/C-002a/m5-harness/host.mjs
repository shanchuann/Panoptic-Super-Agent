import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const template = new URL('./profile-common.yml', import.meta.url)
const helper = fileURLToPath(new URL('./windows.ps1', import.meta.url))
const team = '@deepseek-ai/dsh-experimental-agent-team-profile'
const allowedEnv = /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programdata|programfiles.*|systemdrive|homedrive|homepath|n[oO]_proxy)$/i
const safeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowedEnv.test(key)))
const localUrl = /https?:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/

export async function windows(action, extra) {
  const child = spawn('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', helper, '-Action', action], {
    windowsHide: true, stdio: 'ignore', env: { ...safeEnv, ...extra },
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, 'Windows helper failed: ' + action)
}

export async function createProfile(home, arm, { sentinel, credentialSource } = {}) {
  assert.ok(arm === 'A' || arm === 'B')
  const profile = 'm5' + arm.toLowerCase()
  await mkdir(home)
  await mkdir(join(home, 'agents'))
  await mkdir(join(home, 'sessions'))
  const root = join(home, 'profiles', profile)
  await mkdir(root, { recursive: true })
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  if (arm === 'B') bundles.push(team)
  const config = await readFile(template, 'utf8')
  let patch = config
  if (sentinel) {
    // No real model route or credential in dry mode. Count and reject any
    // unexpected request before it could reach a provider.
    patch = config.replaceAll('https://opencode.ai/zen/go/v1', sentinel)
    await writeFile(join(home, '.credentials.yaml'),
      'version: 1\nrefs:\n  OPENCODE_GO_API_KEY: m5-loopback-placeholder\nrecords: {}\n', { flag: 'wx' })
  } else {
    assert.ok(credentialSource, 'A dedicated credential file is required')
    await windows('credential', {
      M5_CREDENTIAL_SOURCE: credentialSource, M5_CREDENTIAL_DESTINATION: join(home, '.credentials.yaml'),
    })
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', private: true, dependencies: {}, dsh: { profile: { bundles } },
  }))
  await writeFile(join(root, 'cordis.yml'), '[]\n')
  await writeFile(join(root, 'cordis.patch.yml'), patch)
  return profile
}

export async function modelSentinel() {
  let requests = 0
  const server = createServer((_request, response) => {
    requests++
    response.writeHead(503).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/v1',
    requests: () => requests,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

export async function withHost({ repo, home, arm, profile, dry, built = false }, operate) {
  const args = [...(built ? ['apps/cli/lib/bin.js'] : ['--import', 'tsx/esm', 'apps/cli/src/bin.ts']), '--pcs', '--profile', profile,
    '--patch', 'apps/web/tests/pin-browse-picker.overlay.yml']
  if (arm === 'B') args.push('--patch', 'packages/bundle/web-app/workbench.patch.yml')
  args.push('--host', '127.0.0.1', '--port', '0', '--no-open')
  const started = performance.now()
  const child = spawn(process.execPath, args, {
    cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...safeEnv, PCS_HOME: home },
  })
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }), () => ({ spawnFailed: true }))
  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await windows('stop-tree', { M5_OWNED_PID: String(child.pid) })
    }
    const exit = await Promise.race([exited, delay(15_000, null, { ref: false })])
    assert.ok(exit, 'Owned Host did not exit')
    return exit
  }
  let live
  let diagnostics = ''
  const ready = new Promise(resolve => {
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buffer = (buffer + chunk).slice(-8192)
      const line = buffer.split(/\r?\n/).find(line => line.startsWith('Panoptic Super:') && localUrl.test(line))
      if (line && /\r?\n/.test(buffer.slice(buffer.indexOf(line) + line.length))) resolve(new URL(line.match(localUrl)[0]))
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', chunk => {
      if (dry) diagnostics = (diagnostics + chunk).slice(-3000)
    })
  })
  try {
    live = await Promise.race([ready, exited.then(() => null), delay(60_000, null, { ref: false })])
    assert.ok(live, 'Host did not publish a local login URL' + (dry && diagnostics
      ? ': ' + diagnostics.replace(/https?:\/\/[^\s]+/g, '[URL]') : ''))
    return await operate(live, { startupMs: Math.round(performance.now() - started) }, { stop, exited })
  } finally {
    await stop()
    if (live) {
      // Bind the same address to verify it was released. An auth failure
      // or an HTTP error would still leave the port occupied.
      const check = createServer()
      check.listen(Number(live.port), '127.0.0.1')
      await once(check, 'listening')
      await new Promise((resolve, reject) => check.close(error => error ? reject(error) : resolve()))
    }
  }
}

export async function withWorkspace(repo, arm, url, operate) {
  const require = createRequire(join(repo, 'apps/web/package.json'))
  const { chromium } = require('playwright')
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
    await context.route('**/*', route => ['blob:', 'data:', url.origin + '/']
      .some(prefix => route.request().url().startsWith(prefix)) ? route.continue() : route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(30_000)
    let pageErrors = 0
    page.on('pageerror', () => { pageErrors++ })
    page.on('console', message => { if (message.type() === 'error') pageErrors++ })
    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    assert.equal(response?.status(), 200)
    // Some clean homes briefly project onboarding as pending before the
    // settings subscription resolves. Report a stuck dialog by name.
    const onboarding = page.getByRole('dialog', { name: 'Preview Notice' })
    await onboarding.waitFor({ state: 'hidden', timeout: 15_000 })
    try {
      await page.getByRole('button', { name: 'New workspace', exact: true }).click({ timeout: 12_000 })
    } catch (error) {
      const labels = await page.getByRole('dialog').evaluateAll(dialogs => dialogs.map(dialog => ({
        label: dialog.getAttribute('aria-label'),
        heading: dialog.querySelector('h1, h2, h3, [role=heading]')?.textContent,
        buttons: Array.from(dialog.querySelectorAll('button')).map(button => button.textContent),
      })))
      throw new Error('Workspace registration unavailable: ' + JSON.stringify(labels), { cause: error })
    }
    const picker = page.getByRole('dialog', { name: 'Select Workspace Directory' })
    await picker.getByRole('button', { name: 'Edit path' }).click()
    const input = picker.getByRole('textbox', { name: 'Edit path' })
    await input.fill(repo)
    await input.press('Enter')
    await picker.getByRole('button', { name: 'Open', exact: true }).click()
    await picker.waitFor({ state: 'hidden' })
    const composer = page.locator('[data-composer-input][contenteditable="true"]')
    await composer.waitFor()
    await page.getByText('DeepSeek V4.1 Flash', { exact: true }).waitFor()
    await page.getByText('Workspace Write', { exact: true }).waitFor()
    const workbench = page.getByRole('button', { name: 'Workbench', exact: true })
    await workbench.waitFor({ state: arm === 'B' ? 'visible' : 'hidden' })
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(pageErrors, 0)
    return await operate(page, composer)
  } finally {
    await browser.close()
  }
}
