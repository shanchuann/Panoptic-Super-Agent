/** One Windows x64 Job experiment, run after build. No caller-provided commands or file targets. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { AclSandbox } from '../../../packages/sandbox/sandbox-windows-acl/lib/index.js'

assert.equal(process.platform + process.arch, 'win32x64')
const self = fileURLToPath(import.meta.url)
const requireAcl = createRequire(new URL('../../../packages/sandbox/sandbox-windows-acl/package.json', import.meta.url))
const flags = 0x2000 | 0x8 // KILL_ON_JOB_CLOSE | ACTIVE_PROCESS, neither breakaway bit.
const dirs = ['workspace', 'outside', 'state']
const bind = async port => {
  const server = createServer()
  server.listen({ host: '127.0.0.1', port, exclusive: true })
  await once(server, 'listening')
  return server
}

async function fixture(mode) {
  assert.ok(process.cwd().startsWith(join(tmpdir(), 'pcs-p31-')))
  assert.equal(process.env.PCS_HOME, join(process.cwd(), 'state'))
  const kernel = requireAcl('koffi').load('kernel32.dll')
  const lastError = kernel.func('uint32_t __stdcall GetLastError()')
  if (mode !== 'probe') {
    const open = kernel.func('void * __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')
    const lock = open('lock', 0x80000000, 0, null, 3, 0, null)
    assert.ok(lock && lock !== 0xffffffffffffffffn)
    const server = await bind(0)
    console.log('READY', process.pid, server.address().port)
    if (mode === 'crash') setTimeout(() => process.exit(71), 1200)
    return
  }
  const writes = dirs.map(dir => {
    try {
      writeFileSync(join(dir, 'marker'), 'probe', { flag: 'wx' })
      return 'allowed'
    } catch (error) { return error.code }
  })
  const create = kernel.func('int __stdcall CreateProcessW(str16, void *, void *, void *, int, uint32_t, void *, void *, void *, void *)')
  const close = kernel.func('int __stdcall CloseHandle(void *)')
  const terminate = kernel.func('int __stdcall TerminateProcess(void *, uint32_t)')
  const system = join(process.env.SystemRoot, 'System32')
  const results = []
  for (const [name, exe, args, inherit, extra] of [
    ['node', process.execPath, '-e "process.exit(37)"', 0, 0],
    ['cmd', join(system, 'cmd.exe'), '/d /c exit 38', 0, 0],
    ['powershell', join(system, 'WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile -NonInteractive -Command "exit 39"', 0, 0],
    ['inherit', process.execPath, '-e "process.exit(40)"', 1, 0],
    ['breakaway', process.execPath, '-e "process.exit(41)"', 1, 0x01000000],
  ]) {
    assert.ok(existsSync(exe))
    const startup = Buffer.alloc(104)
    startup.writeUInt32LE(104)
    const info = Buffer.alloc(24)
    const line = Buffer.from('"' + exe + '" ' + args + '\0', 'utf16le')
    const created = create(exe, line, null, null, inherit, 0x08000000 | extra, null, null, startup, info)
    const error = lastError()
    if (created) {
      terminate(info.readBigUInt64LE(), 42)
      close(info.readBigUInt64LE(8))
      close(info.readBigUInt64LE())
    }
    results.push({ name, created, error: created ? 0 : error, pid: info.readUInt32LE(16) })
  }
  console.log(JSON.stringify({ writes, results }))
  if (!writes.every(code => ['EPERM', 'EACCES'].includes(code))
    || !results.every(row => !row.created && row.error === (row.name === 'breakaway' ? 5 : 1816) && !row.pid)) process.exitCode = 1
}

// Use an isolated short-lived launcher. Only its own binding table is instrumented.
async function launch(mode) {
  const sandbox = new AclSandbox({ mode: 'read-only', tempDir: null, writableDirs: [] })
  await sandbox.init()
  try {
    const api = sandbox.api
    let verified = false
    let job
    const original = api.setInformationJobObject
    const resume = api.resumeThread
    sandbox.api = {
      ...api,
      setInformationJobObject(handle, cls, info, size) {
        if (cls !== 9 || size !== 144) return 0
        info.writeUInt32LE(flags, 16)
        info.writeUInt32LE(1, 40)
        if (!original(handle, cls, info, size)) return 0
        const check = Buffer.alloc(size)
        if (!api.queryInformationJobObject(handle, cls, check, size, null)
          || check.readUInt32LE(16) !== flags || check.readUInt32LE(40) !== 1) return 0
        job = handle
        return 1
      },
      resumeThread(thread) {
        const accounting = Buffer.alloc(48)
        if (!job || !api.queryInformationJobObject(job, 1, accounting, 48, null)
          || accounting.readUInt32LE(40) !== 1) return 0xffffffff
        verified = true
        return resume(thread)
      },
    }
    const [command, args] = target(mode)
    const child = sandbox.spawn({ command, args, cwd: process.cwd(), stdio: 'inherit' })
    assert.ok(verified)
    process.send({ pid: child.pid, flags, limit: 1 })
    const stop = () => {
      if (!api.terminateJobObject(job, 73)) throw new Error('TerminateJobObject failed')
    }
    process.on('message', stop)
    const timer = setTimeout(stop, 90000)
    while (true) {
      const accounting = Buffer.alloc(48)
      assert.ok(api.queryInformationJobObject(job, 1, accounting, 48, null))
      if (accounting.readUInt32LE(40) === 0) break
      await delay(30)
    }
    clearTimeout(timer)
    process.off('message', stop)
    const result = await child.wait()
    process.exitCode = result.exitCode
  } finally {
    sandbox.dispose()
    process.disconnect()
  }
}

function target(mode) {
  if (mode === 'claude') {
    return [join(process.env.USERPROFILE, '.local/bin/claude.exe'), [
      '-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk',
      '--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands',
    ]]
  }
  if (mode === 'codex' || mode === 'startup' || mode === 'auth') {
    const bin = process.env.PATH.split(';').map(p =>
      join(p, 'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'))
      .find(p => existsSync(p))
    assert.ok(bin)
    if (mode === 'auth') return [bin, ['login', 'status']]
    return [bin, ['exec', '--sandbox', 'read-only', '--json', '--skip-git-repo-check',
      '--ignore-user-config', '--ignore-rules', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
      ...['shell_tool', 'unified_exec', 'hooks', 'plugins', 'apps', 'browser_use', 'computer_use', 'multi_agent',
        'skill_mcp_dependency_install', 'memories', 'image_generation'].flatMap(key => ['--disable', key]), '-']]
  }
  return [process.execPath, [self, 'fixture', mode]]
}

function alive(pid) {
  try { process.kill(pid, 0) } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
  return true
}

async function test(mode) {
  const root = mkdtempSync(join(tmpdir(), 'pcs-p31-'))
  const real = mode === 'claude' || mode === 'codex'
  const diagnostic = mode === 'startup' || mode === 'auth'
  const lifecycle = !real && !diagnostic && mode !== 'probe'
  const start = Date.now()
  const allowed = ['path', 'home', 'userprofile', 'appdata', 'localappdata', 'systemroot', 'windir', 'temp', 'tmp',
    'lang', 'username', 'pathext', 'comspec', 'programfiles', 'systemdrive']
  if (mode === 'claude') allowed.push('anthropic_auth_token', 'anthropic_base_url')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.includes(key.toLowerCase())))
  env.PCS_HOME = join(root, 'state')
  for (const dir of dirs) mkdirSync(join(root, dir))
  const lock = join(root, 'lock')
  writeFileSync(lock, 'fixture')
  const launcher = spawn(process.execPath, [self, 'launch', mode], {
    cwd: root, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], timeout: 105000,
  })
  let pid
  let stdout = ''
  let stderr = ''
  let port
  let locked = false
  let timer
  launcher.on('message', msg => { pid = msg.pid })
  launcher.stderr.on('data', bytes => { stderr += bytes })
  launcher.stdout.on('data', bytes => {
    stdout += bytes
    const match = /READY (\d+) (\d+)\r?\n/.exec(stdout)
    if (!lifecycle || port || !match) return
    port = Number(match[2])
    try { renameSync(lock, lock + '.unexpected') } catch (error) {
      locked = ['EPERM', 'EBUSY', 'EACCES'].includes(error.code)
    }
    if (mode === 'owner-exit') launcher.kill()
    if (mode === 'cancel') launcher.send('stop')
    if (mode === 'timeout') timer = setTimeout(() => launcher.send('stop'), 800)
  })
  launcher.stdin.on('error', error => {
    if (error.code !== 'EPIPE') console.error(error.code)
  })
  launcher.stdin.end(real ? 'Text only. No files, commands or tools. What is 23 + 18? Return only the number.' : '')
  try {
    const [code, signal] = await once(launcher, 'close')
    clearTimeout(timer)
    const files = dirs.map(dir => readdirSync(join(root, dir)).length)
    console.log(mode, new Date(start).toISOString(), Date.now() - start, 'ms', { code, signal, verified: !!pid, files })
    if (!real && !diagnostic) console.log(stdout.trim().replace(/READY \d+ \d+/, 'READY'), stderr.slice(0, 320))
    if (diagnostic || (real && code)) {
      const safe = stderr.replaceAll(process.env.USERPROFILE, '<user>').replaceAll(root, '<temp>')
      const patterns = [/failed to clean up stale/gi, /os error \d+/gi, /no prompt/gi, /logged in using ChatGPT/gi]
      console.log(patterns.flatMap(pattern => safe.match(pattern) ?? []))
    }
    if (real) {
      const usage = []
      for (const line of stdout.trim().split(/\r?\n/)) {
        if (!line.startsWith('{')) continue
        const event = JSON.parse(line)
        if (event.usage) {
          const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, cached_input_tokens } = event.usage
          usage.push({ input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, cached_input_tokens })
        }
      }
      const matched = /"(?:text|result)"\s*:\s*"41"/.test(stdout)
      console.log({ matched, usage, sizes: [stdout.length, stderr.length] })
      if (!matched) process.exitCode = 1
    }
    assert.ok(pid)
    for (let i = 0; i < 50 && alive(pid); i++) await delay(50)
    assert.ok(!alive(pid))
    if (lifecycle) {
      assert.ok(port && locked)
      assert.deepEqual(files, [0, 0, 0])
      const check = await bind(port)
      await new Promise(resolve => check.close(resolve))
      renameSync(lock, lock + '.released')
      console.log('root gone, port rebound, lock released')
      if (mode !== 'owner-exit') assert.equal(code, mode === 'crash' ? 71 : 73)
    } else if (code !== 0 || files.some(Boolean)) process.exitCode = 1
  } finally {
    rmSync(root, { recursive: true, maxRetries: 5 })
  }
}



// Check file access using the suspended process token. Do not read or modify file contents.
function checkAccess(handle) {
  const koffi = requireAcl('koffi')
  const kernel = koffi.load('kernel32.dll')
  const adv = koffi.load('advapi32.dll')
  const token = Buffer.alloc(8)
  const container = Buffer.alloc(4)
  const length = Buffer.alloc(4)
  const openToken = adv.func('int OpenProcessToken(void *, uint32_t, void *)')
  const getToken = adv.func('int GetTokenInformation(void *, int, void *, uint32_t, void *)')
  const impersonate = adv.func('int ImpersonateLoggedOnUser(void *)')
  const revert = adv.func('int RevertToSelf()')
  const open = kernel.func('void * CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')
  const lastError = kernel.func('uint32_t GetLastError()')
  const close = kernel.func('int CloseHandle(void *)')
  const path = join(process.env.USERPROFILE, '.codex/auth.json')
  assert.ok(openToken(handle, 10, token))
  const auth = token.readBigUInt64LE()
  try {
    assert.ok(getToken(auth, 29, container, 4, length))
    assert.equal(container.readUInt32LE(), 1)
    const present = existsSync(path)
    assert.ok(impersonate(auth))
    let error
    try {
      const file = open(path, 0x80000000, 7, null, 3, 0x02000000, null)
      error = lastError()
      if (file !== 0xffffffffffffffffn && file) {
        close(file)
        error = 0
      }
    } finally {
      if (!revert()) process.abort()
    }
    console.log('loginRead', { present, error })
    if (error !== 0) process.exitCode = 1
  } finally { close(auth) }
}

// AppContainer admission only. Never resume an image or grant the profile access to user files.
function admission() {
  const koffi = requireAcl('koffi')
  const kernel = koffi.load('kernel32.dll')
  const user = koffi.load('userenv.dll')
  const createProfile = user.func('int CreateAppContainerProfile(str16, str16, str16, void *, uint32_t, void *)')
  const remove = user.func('int DeleteAppContainerProfile(str16)')
  const free = koffi.load('advapi32.dll').func('void * FreeSid(void *)')
  const init = kernel.func('int InitializeProcThreadAttributeList(void *, uint32_t, uint32_t, void *)')
  const update = kernel.func('int UpdateProcThreadAttribute(void *, uint32_t, size_t, void *, size_t, void *, void *)')
  const dispose = kernel.func('void DeleteProcThreadAttributeList(void *)')
  const create = kernel.func('int CreateProcessW(str16, void *, void *, void *, int, uint32_t, void *, str16, void *, void *)')
  const lastError = kernel.func('uint32_t GetLastError()')
  const close = kernel.func('int CloseHandle(void *)')
  const wait = kernel.func('uint32_t WaitForSingleObject(void *, uint32_t)')
  const stop = kernel.func('int TerminateProcess(void *, uint32_t)')
  const name = 'PCS.Probe.' + crypto.randomUUID()
  const capabilities = Buffer.alloc(24)
  const system = join(process.env.SystemRoot, 'System32')
  const size = Buffer.alloc(8)
  init(null, 2, 0, size)
  const list = Buffer.alloc(Number(size.readBigUInt64LE()))
  const childPolicy = Buffer.alloc(4)
  childPolicy.writeUInt32LE(1)
  const startup = Buffer.alloc(112)
  startup.writeUInt32LE(112)
  startup.writeBigUInt64LE(koffi.address(list), 104)
  assert.equal(createProfile(name, name, name, null, 0, capabilities), 0)
  try {
    assert.ok(init(list, 2, 0, size))
    try {
      assert.ok(update(list, 0, 0x20009, capabilities, capabilities.length, null, null))
      assert.ok(update(list, 0, 0x2000e, childPolicy, childPolicy.length, null, null))
      for (const mode of ['control', 'claude', 'codex']) {
        const exe = mode === 'control' ? join(system, 'cmd.exe') : target(mode)[0]
        assert.ok(existsSync(exe))
        const info = Buffer.alloc(24)
        const created = create(exe, null, null, null, 0, 0x08080004, null, system, startup, info)
        const error = lastError()
        if (created) {
          const handle = info.readBigUInt64LE()
          try {
            if (mode === 'codex') checkAccess(handle)
          } finally {
            assert.ok(stop(handle, 0))
            assert.equal(wait(handle, 5000), 0)
            close(info.readBigUInt64LE(8))
            close(handle)
          }
        } else process.exitCode = 1
        console.log(mode, { created, error: created ? 0 : error })
      }
    } finally { dispose(list) }
  } finally {
    free(capabilities.readBigUInt64LE())
    assert.equal(remove(name), 0)
    console.log('temporary profile deleted')
  }
}

const [, , role, mode] = process.argv
if (role === 'launch' && process.send) await launch(mode)
else if (role === 'fixture') await fixture(mode)
else if (role === 'admission') admission()
else if (role === 'diagnose') {
  for (const name of ['auth', 'startup']) await test(name)
} else if (role === 'live') {
  for (const name of ['claude', 'codex']) await test(name)
} else {
  for (const name of ['probe', 'cancel', 'timeout', 'crash', 'owner-exit']) await test(name)
}
