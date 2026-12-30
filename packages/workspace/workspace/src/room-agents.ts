/** Room-only discovery of existing local registrations. No adapter is launched by this read. */
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { fullyQualifiedWorkspacePath } from './paths.ts'
import type { LocalRoomAgent, WorkspaceId } from './types.ts'

const clients = new Map([
  ['codex', 'Codex'], ['claude', 'Claude Code'], ['dsh', 'DeepSeek Harness'],
  ['gemini', 'Gemini CLI'], ['cursor-agent', 'Cursor Agent'],
])

const localTool = z.object({
  id: z.string().regex(/^mcp-[a-z0-9-]{1,44}$/),
  name: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/[a-zA-Z0-9_/-]*$/),
  tool: z.string().min(1).max(128),
  argument: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
}).strict()

const registration = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,48}$/),
  seen: z.int().nonnegative(),
})

async function present(path: string, directory: boolean): Promise<boolean> {
  try {
    const info = await lstat(path)
    if (directory ? !info.isDirectory() : !info.isFile()) throw new Error('Unexpected local registration path')
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

/**
 * Read only names and registration state from the selected PCS project's existing peer database.
 * @param workspaceId - Workspace already authorized by the local owner route.
 * @param signal - Cancelled on room exit or a superseding read.
 * @returns Active registrations and machine-configured tools, without addresses or connection data.
 */
export async function registeredAgents(workspaceId: WorkspaceId, signal: AbortSignal): Promise<readonly LocalRoomAgent[]> {
  signal.throwIfAborted()
  const home = process.env.PCS_HOME
  if (process.env.PANOPTIC_STANDALONE !== '1' || process.env.PCS_COLLABORATION === '0' || !home) return []
  if (!fullyQualifiedWorkspacePath(home)) throw new Error('PCS requires an absolute home directory')
  const root = join(home, 'peers')
  if (!await present(root, true)) return []
  const results = new Map<string, LocalRoomAgent>()
  const config = join(root, 'mcp.json')
  if (await present(config, false)) {
    const tools = localTool.array().parse(JSON.parse(await readFile(config, { encoding: 'utf8', signal })))
    for (const { id, name } of tools) {
      if (results.has(id)) throw new Error('Duplicate local registration')
      results.set(id, { id, name, status: 'registered' })
    }
  }
  const room = join(root, createHash('sha256').update(workspaceId).digest('hex'))
  const file = join(room, 'bus.sqlite')
  if (await present(room, true) && await present(file, false)) {
    const { DatabaseSync } = await import('node:sqlite')
    signal.throwIfAborted()
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const rows = db.prepare('SELECT id, seen FROM peers WHERE active=1 ORDER BY id').all()
      for (const row of rows) {
        const { id, seen } = registration.parse(row)
        const name = clients.get(id) ?? results.get(id)?.name
        if (name) results.set(id, { id, name, status: seen < Date.now() - 15_000 ? 'offline' : 'registered' })
      }
    } finally {
      db.close()
    }
  }
  signal.throwIfAborted()
  return [...results.values()]
}
