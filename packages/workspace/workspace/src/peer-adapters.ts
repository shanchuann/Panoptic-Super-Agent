/** Fixed noninteractive adapters. Never accept commands, arguments or paths from the browser. */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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
export function discover(path = process.env.PATH ?? ''): { id: string; name: string; file: string }[] {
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

/** Only these clients support the restricted text-only review profile.
 * @param id - Discovered adapter.
 * @returns Whether the client may receive a review.
 */
export function reviewCapable(id: string): boolean {
  return id === 'codex' || id === 'claude'
}

function argumentsFor(id: string, context?: string) {
  const resume = context ? ['--resume', context] : []
  switch (id) {
    case 'codex': return ['exec', '--sandbox', 'read-only', '--json', '--skip-git-repo-check',
      '--ignore-user-config', '--ignore-rules', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
      ...['shell_tool', 'unified_exec', 'hooks', 'plugins', 'apps', 'browser_use', 'computer_use', 'multi_agent',
        'skill_mcp_dependency_install', 'memories', 'image_generation'].flatMap(feature => ['--disable', feature]),
      ...context ? ['resume', context] : [], '-']
    case 'claude': return ['-p', '--output-format', 'json', '--tools', '', '--permission-mode', 'dontAsk',
      '--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', ...resume]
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
export async function invoke(client: ReturnType<typeof discover>[number], input: string, context: string | undefined, signal: AbortSignal):
Promise<{ text: string; handle: string | undefined }> {
  if (!reviewCapable(client.id)) return await runClient(client, input, context, signal)
  const cwd = await mkdtemp(join(tmpdir(), 'pcs-readonly-'))
  try {
    return await runClient(client, input, context, signal, cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function runClient(client: ReturnType<typeof discover>[number], input: string, context: string | undefined,
  signal: AbortSignal, cwd?: string) {
  const args = argumentsFor(client.id, context)
  const script = client.file.endsWith('.js')
  const child = spawn(script ? process.execPath : client.file, script ? [client.file, ...args] : args, {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal, timeout: 1800000,
  })
  const raw = await new Promise<string>((resolve, reject) => {
    let output = ''
    let failure: Error | undefined
    child.on('error', (error) => { failure = error })
    child.stdin.on('error', (error) => {
      failure = error
      child.kill()
    })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (output.length + chunk.length > 8388608) {
        child.kill()
        failure = new Error('excess-output')
      } else output += chunk
    })
    child.on('close', (code) => {
      if (code === 0 && !failure) resolve(output)
      else reject(failure ?? new Error('client-failed'))
    })
    child.stdin.end(input)
  })
  let text = ''
  let handle: string | undefined
  const stream = client.id === 'codex' || client.id === 'dsh'
  for (const line of stream ? raw.trim().split(/\r?\n/) : [raw]) {
    const row = event.parse(JSON.parse(line))
    if (row.is_error) throw new Error('client-failed')
    const reported = row.thread_id ?? row.sessionId ?? row.session_id
    if (handle && reported && reported !== handle) throw new Error('wrong-context')
    handle = reported ?? handle
    if (row.item?.type === 'agent_message') text = row.item.text ?? ''
    if (row.type === 'final') text = row.text ?? ''
    if (!stream) text = row.result ?? row.response ?? ''
  }
  if ((context && context !== handle) || !text || (handle && !/^[a-z0-9][a-z0-9_.:-]{0,255}$/i.test(handle))) {
    throw new Error('bad-response')
  }
  return { text, handle }
}
