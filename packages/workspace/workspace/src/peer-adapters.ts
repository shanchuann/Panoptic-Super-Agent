/** Fixed noninteractive adapters. Never accept commands, arguments or paths from the browser. */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const known = [
  ['codex', 'Codex', '@openai/codex/bin/codex.js'],
  ['claude', 'Claude Code', '@anthropic-ai/claude-code/cli.js'],
  ['dsh', 'DeepSeek Harness', '@deepseek-ai/dsh/lib/bin.js'],
  ['gemini', 'Gemini CLI', '@google/gemini-cli/dist/index.js'],
  ['cursor-agent', 'Cursor Agent', ''],
] as const

/** Detect installed clients without starting or authenticating them.
 * @param path - Host executable search path.
 * @returns Absolute launch paths and display names.
 */
export function discover(path = process.env.PATH ?? '') {
  const dirs = path.split(delimiter).filter(folder => isAbsolute(folder) && !folder.includes('node_modules'))
  return known.flatMap(([id, name, entry]) => {
    for (const folder of dirs) {
      const file = join(folder, process.platform === 'win32' ? id + '.exe' : id)
      if (existsSync(file)) return [{ id, name, file }]
      const script = join(folder, 'node_modules', entry)
      if (entry && existsSync(script)) return [{ id, name, file: script }]
    }
    return []
  })
}

function argumentsFor(id: string, context?: string) {
  const resume = context ? ['--resume', context] : []
  switch (id) {
    case 'codex': return ['exec', '--sandbox', 'read-only', '--json', '--skip-git-repo-check',
      ...context ? ['resume', context] : [], '-']
    case 'claude': return ['-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk', ...resume]
    case 'dsh': return ['headless', '--json', '--permission-mode', 'read-only', '--approval-policy', 'ask',
      ...context ? ['--session-id', context] : [], '-']
    case 'gemini': return ['--approval-mode', 'plan', '--output-format', 'json', ...resume]
    case 'cursor-agent': return ['--print', '--mode', 'ask', '--output-format', 'json', ...resume]
    default: throw new Error('unknown-adapter')
  }
}

const event = z.object({
  sessionId: z.string().optional(), session_id: z.string().optional(), thread_id: z.string().optional(),
  type: z.string().optional(), is_error: z.boolean().optional(), result: z.string().optional(),
  response: z.string().optional(), text: z.string().optional(),
  item: z.object({ type: z.string(), text: z.string().optional() }).optional(),
})

/** Invoke an installed client in its own context.
 * @param client - Host-discovered executable.
 * @param input - Unchanged task body.
 * @param context - Native conversation handle, if resuming.
 * @param signal - Cancellation on adapter shutdown.
 * @returns Visible final output and optional handle.
 */
export async function invoke(client: ReturnType<typeof discover>[number], input: string, context: string | undefined, signal: AbortSignal) {
  const args = argumentsFor(client.id, context)
  const script = client.file.endsWith('.js')
  const child = spawn(script ? process.execPath : client.file, script ? [client.file, ...args] : args, {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal, timeout: 1800000,
  })
  const raw = await new Promise<string>((resolve, reject) => {
    let output = ''
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (output.length + chunk.length > 8388608) {
        child.kill()
        reject(new Error('excess-output'))
      } else output += chunk
    })
    child.on('close', code => code === 0 ? resolve(output) : reject(new Error('client-failed')))
    child.stdin.end(input)
  })
  let text = ''
  let handle = context
  const stream = client.id === 'codex' || client.id === 'dsh'
  for (const line of stream ? raw.trim().split(/\r?\n/) : [raw]) {
    const row = event.parse(JSON.parse(line))
    if (row.is_error) throw new Error('client-failed')
    handle = row.thread_id ?? row.sessionId ?? row.session_id ?? handle
    if (row.item?.type === 'agent_message') text = row.item.text ?? ''
    if (row.type === 'final') text = row.text ?? ''
    if (!stream) text = row.result ?? row.response ?? ''
  }
  if (!text || (handle && !/^[a-z0-9][a-z0-9_.:-]{0,255}$/i.test(handle))) throw new Error('bad-response')
  return { text, handle }
}
