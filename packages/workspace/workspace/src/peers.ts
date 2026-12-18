/** Owner controls for local PCS adapters, independent of the Session tree. */
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { endpoint } from './peer-mcp.ts'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { discover } from './peer-adapters.ts'
import { PeerBus, digest } from './peer-bus.ts'
import type { PeerCommand, PeerSnapshot, ProjectTeamCommandResult } from './types.ts'

function launch(database: string, cwd: string, id: string, token: string, signal: AbortSignal,
  tool?: typeof endpoint._output): Promise<void> {
  const source = import.meta.url.endsWith('.ts')
  const built = import.meta.url.endsWith('/types/peers.js') ? './peer-worker.js' : './types/peer-worker.js'
  const allowed = new Set([
    'path', 'home', 'userprofile', 'appdata', 'localappdata', 'systemroot', 'windir', 'temp', 'tmp',
    'lang', 'username', 'pathext', 'comspec', 'programfiles', 'systemdrive',
  ])
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())))
  const child = spawn(process.execPath, [fileURLToPath(new URL(source ? './peer-worker.ts' : built, import.meta.url))], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: true, windowsHide: true, cwd, env,
  })
  return new Promise<void>((resolve, reject) => {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)])
    function failed() {
      child.kill()
      timeout.removeEventListener('abort', failed)
      reject(new Error('adapter-not-ready'))
    }
    timeout.addEventListener('abort', failed, { once: true })
    child.once('error', failed)
    child.once('exit', failed)
    child.once('message', (ready) => {
      if (ready !== 'ready') return failed()
      timeout.removeEventListener('abort', failed)
      child.off('exit', failed)
      child.disconnect()
      child.unref()
      resolve()
    })
    child.send({ database, id, token, tool })
  })
}

/** The UI may select installed adapters by ID only. */
export class LocalPeers {
  private readonly opened = new Map<string, PeerBus>()
  private readonly clients: readonly { id: string; name: string }[]
  private readonly tools: readonly (typeof endpoint._output)[]
  private readonly home: string | undefined

  constructor(home = process.env.PANOPTIC_STANDALONE === '1' && process.env.PCS_COLLABORATION !== '0'
    ? process.env.PCS_HOME : undefined) {
    this.home = home
    const path = home && join(home, 'peers', 'mcp.json')
    this.tools = path && existsSync(path) ? endpoint.array().parse(JSON.parse(readFileSync(path, 'utf8'))) : []
    this.clients = home ? [...discover(), ...this.tools] : []
    if (new Set(this.clients.map(item => item.id)).size !== this.clients.length) throw new Error('duplicate-peer')
  }

  private open(workspace: string) {
    if (!this.home) return undefined
    const root = join(this.home, 'peers', digest(workspace))
    const database = join(root, 'bus.sqlite')
    let bus = this.opened.get(database)
    if (!bus) {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      bus = new PeerBus(database)
      this.opened.set(database, bus)
    }
    return { bus, database }
  }

  /** Read visible messages and current adapter liveness.
   * @param workspace - Authorized workspace.
   * @returns Local roster and latest 200 messages when enabled.
   */
  read(workspace: string): PeerSnapshot | undefined {
    const db = this.open(workspace)?.bus.db
    if (!db) return undefined
    const agents = this.clients.map(({ id, name }): PeerSnapshot['agents'][number] => {
      const row = db.prepare('SELECT seen,active,port FROM peers WHERE id=?').get(id)
      const pending = db.prepare("SELECT 1 FROM mail WHERE agent=? AND state IN ('queued','running') LIMIT 1").get(id)
      const status = !row || !row.active ? 'available' : Number(row.seen) < Date.now() - 15000 ? 'offline'
        : !row.port || pending ? 'busy' : 'idle'
      return { id, name, status }
    })
    const messages = db.prepare('SELECT events.*,payload FROM events JOIN bodies USING(id) ORDER BY events.rowid DESC LIMIT 200')
      .all().reverse().map(row => ({
        id: String(row.id), from: String(row.sender), to: String(row.recipient), at: Number(row.at),
        type: String(row.kind), correlationId: String(row.correlation), text: String(row.payload),
      }))
    return { agents, messages }
  }

  /** Register, release or address a peer on behalf of the local project owner.
   * @param workspace - Authorized project.
   * @param cwd - Canonical project directory.
   * @param command - Owner's selection.
   * @param signal - Stops pending registration.
   * @returns Command receipt, never a CLI result.
   */
  async execute(workspace: string, cwd: string, command: PeerCommand, signal: AbortSignal): Promise<ProjectTeamCommandResult> {
    signal.throwIfAborted()
    const opened = this.open(workspace)
    const id = command.peer
    const agent = this.read(workspace)?.agents.find(client => client.id === id)
    if (!opened || !agent) return { kind: 'rejected', reason: 'unavailable-peer' }
    const { bus, database } = opened
    if (command.kind === 'register-peer') {
      if (agent.status !== 'available' && agent.status !== 'offline') return { kind: 'rejected', reason: 'already-connected' }
      const token = randomUUID()
      try {
        bus.register(id, token)
        await launch(database, cwd, id, token, signal, this.tools.find(tool => tool.id === id))
      } catch {
        bus.db.prepare('UPDATE peers SET active=0 WHERE id=? AND secret=?').run(id, digest(token))
        return { kind: 'rejected', reason: 'registration-failed' }
      }
    } else {
      if (agent.status !== 'idle') return { kind: 'rejected', reason: 'peer-not-ready' }
      if (command.kind === 'forward-peer') {
        const row = bus.db.prepare("INSERT OR IGNORE INTO forwards SELECT events.id,?,'queued' FROM events "
          + "JOIN peers ON sender=peers.id WHERE events.id=? AND sender<>? AND kind='result' AND recipient='owner' "
          + 'AND active=1 AND seen>=?').run(id, command.messageId, id, Date.now() - 15000)
        if (!row.changes) return { kind: 'rejected', reason: 'invalid-handoff' }
      } else if (command.kind === 'disconnect-peer') {
        bus.db.prepare('UPDATE peers SET active=0 WHERE id=?').run(id)
      } else {
        if ((id.startsWith('mcp-') && command.persistent) || !command.text.trim() || Buffer.byteLength(command.text) > 262144) {
          return { kind: 'rejected', reason: 'invalid-message' }
        }
        bus.send('owner', id, 'task', command.text, (command.persistent ? '' : 'once-') + randomUUID())
      }
    }
    return { kind: 'message-accepted' }
  }

  /** Revoke independent adapters when deleting their workspace, including after a Host restart.
   * @param workspace - Deleted workspace identity.
   */
  revoke(workspace: string): void {
    if (!this.home || !existsSync(join(this.home, 'peers', digest(workspace), 'bus.sqlite'))) return
    const opened = this.open(workspace)
    if (!opened) return
    opened.bus.db.exec('UPDATE peers SET active=0')
    opened.bus.close()
    this.opened.delete(opened.database)
  }

  /** Closing a Web connection never kills an independently registered adapter. */
  close(): void {
    for (const bus of this.opened.values()) bus.close()
    this.opened.clear()
  }
}
