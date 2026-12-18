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

function launch(database: string, cwd: string, id: string, token: string, signal: AbortSignal, executable?: string,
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
    let stopped = false
    function failed() {
      if (stopped) return
      stopped = true
      timeout.removeEventListener('abort', failed)
      child.once('close', () => { reject(new Error('adapter-not-ready')) })
      child.kill()
    }
    timeout.addEventListener('abort', failed, { once: true })
    child.once('error', failed)
    child.once('exit', failed)
    child.once('message', (ready) => {
      if (stopped || ready !== 'ready') return failed()
      stopped = true
      timeout.removeEventListener('abort', failed)
      child.off('exit', failed)
      child.disconnect()
      child.unref()
      resolve()
    })
    child.send({ database, id, token, tool, executable }, (error) => { if (error) failed() })
  })
}

/** The UI may select installed adapters by ID only. */
export class LocalPeers {
  private readonly opened = new Map<string, PeerBus>()
  private readonly clients: readonly { id: string; name: string; file?: string }[]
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

  /** Restart each previously registered CLI at most once, never after an explicit disconnect.
   * @param workspace - Stored workspace identity.
   * @param cwd - Canonical directory from the Host registry.
   * @param signal - Host disposal.
   */
  async recover(workspace: string, cwd: string, signal: AbortSignal): Promise<void> {
    if (!this.home || !existsSync(join(this.home, 'peers', digest(workspace), 'bus.sqlite'))) return
    const opened = this.open(workspace)
    if (!opened) return
    const { bus, database } = opened
    const stale = bus.db.prepare('SELECT peers.id, executable FROM supervision JOIN peers USING(id) '
      + 'WHERE active=1 AND attempted=0 AND seen<?').all(Date.now() - 15000)
    for (const row of stale) {
      if (signal.aborted || this.opened.get(database) !== bus) return
      const client = this.clients.find(item => item.id === row.id && item.file === row.executable)
      if (!client?.file || !existsSync(client.file)) continue
      const token = randomUUID()
      try {
        bus.register(client.id, token, client.file, true)
        await launch(database, cwd, client.id, token, signal, client.file)
      } catch (error) {
        if (this.opened.get(database) !== bus) return
        bus.db.prepare('UPDATE peers SET seen=0 WHERE secret=?').run(digest(token))
        if (!signal.aborted) throw error
      }
    }
  }

  /** Poll only previously opened PCS databases while this Host is alive.
   * @param workspaces - Current Host-owned IDs and directories.
   * @param interval - Time in milliseconds between scans.
   * @param report - Report a failed automatic recovery.
   * @returns Async disposer that drains any registration in progress.
   */
  supervise(workspaces: () => Iterable<[string, { path: string }]>, interval: number,
    report: (error: unknown) => void): () => Promise<void> {
    if (!this.home) return async () => undefined
    const controller = new AbortController()
    let running: Promise<void> | undefined
    const scan = async () => {
      for (const [id, workspace] of workspaces()) {
        if (controller.signal.aborted) return
        try {
          await this.recover(id, workspace.path, controller.signal)
        } catch (error) {
          report(error)
        }
      }
    }
    const timer = setInterval(() => {
      if (!running) running = scan().finally(() => { running = undefined })
    }, interval)
    timer.unref()
    return async () => {
      clearInterval(timer)
      controller.abort()
      await running
    }
  }

  /** Read visible messages and current adapter liveness.
   * @param workspace - Authorized workspace.
   * @returns Local roster and latest 200 messages when enabled.
   */
  read(workspace: string): PeerSnapshot | undefined {
    const db = this.open(workspace)?.bus.db
    if (!db) return undefined
    const agents = this.roster(db)
    const messages = db.prepare('SELECT events.*,payload,reviewer FROM events JOIN bodies USING(id) '
      + 'LEFT JOIN reviews USING(correlation) ORDER BY events.rowid DESC LIMIT 200')
      .all().reverse().map(row => ({
        ...typeof row.reviewer === 'string' ? { reviewer: row.reviewer } : {},
        id: String(row.id), from: String(row.sender), to: String(row.recipient), at: Number(row.at),
        type: String(row.kind), correlationId: String(row.correlation), text: String(row.payload),
      }))
    return { agents, messages }
  }

  private roster(db: PeerBus['db']) {
    return this.clients.map(({ id, name }): PeerSnapshot['agents'][number] => {
      const row = db.prepare('SELECT seen,active,port FROM peers WHERE id=?').get(id)
      const pending = db.prepare("SELECT 1 FROM mail WHERE agent=? AND state IN ('queued','running') "
        + 'UNION ALL SELECT 1 FROM reviews WHERE (author=? OR reviewer=?) AND finished=0 LIMIT 1').get(id, id, id)
      const status = !row || !row.active ? 'available' : Number(row.seen) < Date.now() - 15000 ? 'offline'
        : !row.port || pending ? 'busy' : 'idle'
      const ready = db.prepare('SELECT 1 FROM review_clients WHERE id=?').get(id)
      return { id, name, status, ...ready && status === 'idle' ? { canReview: true } : {} }
    })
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
    const agent = opened && this.roster(opened.bus.db).find(client => client.id === id)
    if (!opened || !agent) return { kind: 'rejected', reason: 'unavailable-peer' }
    const { bus, database } = opened
    if (command.kind === 'register-peer') {
      if (agent.status !== 'available' && agent.status !== 'offline') return { kind: 'rejected', reason: 'already-connected' }
      const token = randomUUID()
      try {
        const executable = this.clients.find(item => item.id === id)?.file
        bus.register(id, token, executable)
        await launch(database, cwd, id, token, signal, executable, this.tools.find(tool => tool.id === id))
      } catch {
        if (this.opened.get(database) === bus) {
          bus.db.prepare('UPDATE peers SET active=0 WHERE id=? AND secret=?').run(id, digest(token))
        }
        return { kind: 'rejected', reason: 'registration-failed' }
      }
    } else {
      if (agent.status !== 'idle') return { kind: 'rejected', reason: 'peer-not-ready' }
      if (command.kind === 'review-peer') {
        const reviewer = command.reviewer
        if (id.startsWith('mcp-') || reviewer === id || reviewer.startsWith('mcp-')
          || !this.clients.some(client => client.id === reviewer) || !command.text.trim() || Buffer.byteLength(command.text) > 262144) {
          return { kind: 'rejected', reason: 'invalid-review' }
        }
        let accepted = false
        bus.transact(() => {
          const available = this.roster(bus.db).filter(client => client.status === 'idle')
          if (!available.some(client => client.id === reviewer && client.canReview)
            || !available.some(client => client.id === id && client.canReview)) return
          const group = randomUUID()
          const task = bus.send('owner', id, 'task', command.text, group)
          bus.db.prepare('INSERT INTO reviews(correlation,author,reviewer,request) VALUES(?,?,?,?)').run(group, id, reviewer, task)
          accepted = true
        })
        if (!accepted) return { kind: 'rejected', reason: 'peer-not-ready' }
      } else if (command.kind === 'forward-peer') {
        const row = bus.db.prepare("INSERT OR IGNORE INTO forwards SELECT events.id,?,'queued' FROM events "
          + "JOIN peers ON sender=peers.id WHERE events.id=? AND sender<>? AND kind='result' AND recipient='owner' "
          + 'AND active=1 AND seen>=?').run(id, command.messageId, id, Date.now() - 15000)
        if (!row.changes) return { kind: 'rejected', reason: 'invalid-handoff' }
      } else if (command.kind === 'disconnect-peer') {
        let released = false
        bus.transact(() => {
          if (this.roster(bus.db).find(client => client.id === id)?.status !== 'idle') return
          bus.db.prepare('UPDATE peers SET active=0 WHERE id=?').run(id)
          bus.db.prepare('DELETE FROM supervision WHERE id=?').run(id)
          released = true
        })
        if (!released) return { kind: 'rejected', reason: 'peer-not-ready' }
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
