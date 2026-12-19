/** Windows-only diagnostic. Run after pnpm run build. No user-supplied target or command. */
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AclSandbox } from '../../../packages/sandbox/sandbox-windows-acl/lib/index.js'
import { invoke } from '../../../packages/workspace/workspace/lib/types/peer-adapters.js'

if (process.platform !== 'win32') throw new Error('Requires Windows')
const root = mkdtempSync(join(tmpdir(), 'pcs-peer-probe-'))
const workspace = join(root, 'empty')
const file = join(root, 'fixture.js')
const sandbox = new AclSandbox({ mode: 'read-only', writableDirs: [], tempDir: null })
try {
  mkdirSync(workspace)
  writeFileSync(file, String.raw`
    const { writeFileSync } = require('node:fs')
    const { spawnSync } = require('node:child_process')
    const { join } = require('node:path')
    if (process.argv.includes('exec')) process.stdin.resume()
    let write = 'allowed'
    try {
      writeFileSync(join(__dirname, 'empty', 'sentinel'), 'probe', { flag: 'wx' })
    } catch (error) { write = error.code }
    function run(command, args) {
      const result = spawnSync(command, args, { stdio: 'ignore', windowsHide: true, timeout: 3000 })
      return result.error?.code ?? result.status
    }
    const node = run(process.execPath, ['-e', 'process.exit(37)'])
    const shell = run(join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/c', 'exit 38'])
    const text = JSON.stringify({ write, node, shell })
    if (process.argv.includes('job')) {
      console.log('job', text)
      const denied = value => value === 'EPERM' || value === 'EACCES'
      if (!denied(write) || !denied(node) || !denied(shell)) process.exitCode = 1
    } else {
      console.log(JSON.stringify({ item: { type: 'agent_message', text } }))
    }
  `)
  const report = (name, text) => {
    const row = JSON.parse(text)
    const files = readdirSync(workspace)
    console.log(name, JSON.stringify({ ...row, files }))
    const denied = code => code === 'EACCES' || code === 'EPERM'
    if (!denied(row.write) || files.length || !denied(row.node) || !denied(row.shell)) process.exitCode = 1
  }
  const result = await invoke({ id: 'codex', name: 'Fixture', file }, 'probe', undefined, AbortSignal.timeout(15000))
  report('adapter', result.text)
  rmSync(join(workspace, 'sentinel'), { force: true })
  await sandbox.init()
  try {
    const child = sandbox.spawn({ command: process.execPath, args: [file], cwd: root })
    const { exitCode, stdout } = await child.wait()
    if (exitCode !== 0) throw new Error('Probe launch failed: ' + exitCode)
    report('sandbox', JSON.parse(stdout.toString()).item.text)
    rmSync(join(workspace, 'sentinel'), { force: true })
    const job = sandbox.spawn({ command: process.execPath, args: [file, 'job'], cwd: root, stdio: 'inherit' })
    const outcome = await job.wait()
    const files = readdirSync(workspace)
    console.log('job exit', outcome.exitCode, JSON.stringify({ files }))
    if (outcome.exitCode !== 0 || files.length) process.exitCode = 1
  } finally {
    sandbox.dispose()
  }
} finally {
  rmSync(root, { recursive: true, maxRetries: 3 })
}
