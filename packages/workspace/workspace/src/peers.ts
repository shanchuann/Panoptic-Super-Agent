/** Owner controls for local PCS adapters, independent of the Session tree. */
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { endpoint } from './peer-mcp.ts'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ProjectRegistry } from './projects.ts'
import type { WorkspaceId } from './types.ts'
import { discover, reviewCapable } from './peer-adapters.ts'
import { PeerBus, digest } from './peer-bus.ts'
import type { PeerCommand, PeerSnapshot, ProjectTeamCommandResult } from './types.ts'

function launch(database: string, cwd: string, id: string, token: string, signal: AbortSignal, executable?: string,
  tool?: z.output<typeof endpoint>): Promise<void> {
  const source = import.meta.url.endsWith('.ts')
  const built = import.meta.url.endsWith('/types/peers.js') ? './peer-worker.js' : './types/peer-worker.js'
  const allowed = new Set([
    'path', 'home', 'userprofile', 'appdata', 'localappdata', 'systemroot', 'windir', 'temp', 'tmp',
    'lang', 'username', 'pathext', 'comspec', 'programfiles', 'systemdrive',
  ])
  if (id === 'claude' && process.platform === 'win32' && process.env.USERPROFILE
    && executable === join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe') && !tool) {
    allowed.add('anthropic_auth_token')
    allowed.add('anthropic_base_url')
  }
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
      if (stopped || ready !== 'ready') { failed(); return }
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
  private readonly reserving = new Set<string>()
  private readonly opened = new Map<string, PeerBus>()
  private readonly clients: readonly { id: string; name: string; file?: string }[]
  private readonly tools: readonly z.output<typeof endpoint>[]
  private readonly home: string | undefined

  constructor(home = process.env.PANOPTIC_STANDALONE === '1' && process.env.PCS_COLLABORATION !== '0'
    ? process.env.PCS_HOME : undefined,
  private readonly projects?: Pick<ProjectRegistry, 'startPeerReview' | 'finishPeerReview' | 'pendingPeerReviews'>) {
    this.home = home
    const path = home && join(home, 'peers', 'mcp.json')
    let configured: unknown = []
    if (path && existsSync(path)) {
      try {
        configured = JSON.parse(readFileSync(path, 'utf8'))
      } catch {
        // Malformed local registrations stay deferred to the room-entry read path.
        configured = []
      }
    }
    this.tools = endpoint.array().parse(configured)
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
        // AbortSignal state can change while the async launch settles.
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- The closing signal is re-checked after await.
        if (!signal.aborted) throw error
      }
    }
  }

  private async reconcile(workspace: string): Promise<void> {
    if (!this.projects || !this.home) return
    const id = brandString<WorkspaceId>(workspace)
    for (const run of this.projects.pendingPeerReviews(id)) {
      const group = run.correlationId
      if (this.reserving.has(group)) continue
      const bus = this.open(workspace)?.bus
      if (!bus) return
      const grant = bus.review(group)
      if (!grant) {
        await this.projects.finishPeerReview(id, run, { actor: 'pcs', failure: 'review-not-dispatched' })
        continue
      }
      if (!grant.finished) {
        const inactive = bus.db.prepare('SELECT peers.id FROM peers LEFT JOIN supervision USING(id) '
          + 'WHERE id IN (?,?) AND (active=0 OR (seen<? AND attempted=1)) LIMIT 1')
          .get(String(grant.author), String(grant.reviewer), Date.now() - 15000)
        if (!inactive) continue
        bus.transact(() => {
          const changed = bus.db.prepare('UPDATE reviews SET finished=1 WHERE correlation=? AND finished=0').run(group)
          if (!changed.changes) return
          bus.db.prepare("UPDATE mail SET state='interrupted' WHERE id IN (SELECT id FROM events WHERE correlation=?) "
            + "AND state IN ('running','queued')").run(group)
          bus.db.prepare("UPDATE sessions SET state='interrupted',updated=? WHERE (id=? OR id=?) AND state IN ('waiting','running')")
            .run(Date.now(), group, String(grant.question))
          bus.send('owner', 'owner', 'error', 'interrupted', group)
        })
      }
      const event = bus.db.prepare('SELECT events.id,events.rowid AS seq,sender,kind,payload FROM events JOIN bodies USING(id) '
        + "WHERE correlation=? AND ((recipient=? AND kind='result') OR (recipient='owner' AND kind='error')) "
        + 'ORDER BY events.rowid DESC LIMIT 1')
        .get(group, grant.request === grant.question ? String(grant.author) : 'owner')
      if (!event) throw new Error('missing-review-receipt')
      const actor = event.sender === 'owner' ? 'pcs' : 'peer:' + String(event.sender)
      await this.projects.finishPeerReview(id, run, event.kind === 'result'
        ? { actor, eventId: String(event.id), seq: Number(event.seq), sha256: digest(String(event.payload)),
          ...grant.answer ? { feedback: { actor: 'peer:' + String(grant.reviewer), id: String(grant.answer) } } : {} }
        : { actor, failure: String(event.payload) })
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
    if (!this.home) return () => Promise.resolve()
    const controller = new AbortController()
    let running: Promise<void> | undefined
    const scan = async () => {
      for (const [id, workspace] of workspaces()) {
        if (controller.signal.aborted) return
        try {
          await this.recover(id, workspace.path, controller.signal)
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- The controller can abort across the earlier await.
          if (!controller.signal.aborted) await this.reconcile(id)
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
      const ready = db.prepare('SELECT 1 FROM readonly_clients WHERE id=?').get(id)
      return { id, name, status, ...ready && reviewCapable(id) && status === 'idle' ? { canReview: true } : {} }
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
      if (command.kind === 'review-peer' || command.kind === 'forward-peer') {
        const source = command.kind === 'forward-peer' ? bus.db.prepare('SELECT events.id,sender,payload FROM events '
          + "JOIN bodies USING(id) JOIN peers ON sender=peers.id WHERE events.id=? AND sender<>? AND kind='result' "
          + "AND recipient='owner' AND active=1 AND seen>=? AND NOT EXISTS "
          + '(SELECT 1 FROM forwards WHERE source=events.id AND target=?)').get(command.messageId, id, Date.now() - 15000, id)
          : undefined
        if (command.kind === 'forward-peer' && !source) return { kind: 'rejected', reason: 'invalid-handoff' }
        const author = source ? String(source.sender) : id
        const reviewer = command.kind === 'review-peer' ? command.reviewer : id
        const text = command.kind === 'review-peer' ? command.text : String(source?.payload)
        if (reviewer === author || !reviewCapable(reviewer) || !this.clients.some(client => client.id === reviewer)
          || !text.trim() || Buffer.byteLength(text) > 262144) {
          return { kind: 'rejected', reason: 'invalid-review' }
        }
        const ready = () => {
          const available = this.roster(bus.db).filter(client => client.canReview)
          return available.some(client => client.id === reviewer)
            && (source !== undefined || available.some(client => client.id === author))
        }
        if (!this.projects || !ready()) return { kind: 'rejected', reason: 'peer-not-ready' }
        const group = source ? 'once-' + String(source.id) + '-' + reviewer : randomUUID()
        const project = brandString<WorkspaceId>(workspace)
        this.reserving.add(group)
        try {
          const run = await this.projects.startPeerReview(project, {
            author, reviewer, group, title: text, manual: !!source,
          })
          let accepted = false
          try {
            signal.throwIfAborted()
            accepted = (() => {
              let value = false
              bus.transact(() => {
                if (!ready()) return
                if (source && !bus.db.prepare("INSERT OR IGNORE INTO forwards VALUES(?,?,'sent')")
                  .run(String(source.id), reviewer).changes) return
                const task = source ? bus.send(author, reviewer, 'query', text, group) : bus.send('owner', author, 'task', text, group)
                bus.db.prepare('INSERT INTO reviews(correlation,author,reviewer,request,question) VALUES(?,?,?,?,?)')
                  .run(group, author, reviewer, task, source ? task : null)
                value = true
              })
              return value
            })()
          } finally {
            if (!accepted) await this.projects.finishPeerReview(project, run, { actor: 'pcs', failure: 'review-not-dispatched' })
          }
          if (!accepted) return { kind: 'rejected', reason: 'peer-not-ready' }
        } finally {
          this.reserving.delete(group)
        }
      } else if (command.kind === 'disconnect-peer') {
        const released = (() => {
          let value = false
          bus.transact(() => {
            if (this.roster(bus.db).find(client => client.id === id)?.status !== 'idle') return
            bus.db.prepare('UPDATE peers SET active=0 WHERE id=?').run(id)
            bus.db.prepare('DELETE FROM supervision WHERE id=?').run(id)
            value = true
          })
          return value
        })()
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
