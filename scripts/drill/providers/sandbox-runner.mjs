/** Deterministic X-001 sandbox runner: executes the caller argv after `--` under a provider tag. */
import { spawn } from 'node:child_process'

const [tag, ...rest] = process.argv.slice(2)
const separator = rest.indexOf('--')
if (tag === undefined || separator < 0) {
  process.stderr.write('drill-sandbox-runner: missing provider tag or -- separator\n')
  process.exit(2)
}
const command = rest[separator + 1]
if (command === undefined) {
  process.stderr.write('drill-sandbox-runner: missing command after --\n')
  process.exit(2)
}
const child = spawn(command, rest.slice(separator + 2), {
  stdio: 'inherit',
  env: { ...process.env, DRILL_SANDBOX_PROVIDER: tag, DRILL_SANDBOX_POLICY: rest.slice(0, separator).join(' ') },
})
child.on('error', (error) => {
  process.stderr.write('drill-sandbox-runner: ' + error.message + '\n')
  process.exit(127)
})
child.on('exit', (code, signal) => {
  if (signal !== null) process.kill(process.pid, signal)
  else process.exit(code ?? 1)
})
