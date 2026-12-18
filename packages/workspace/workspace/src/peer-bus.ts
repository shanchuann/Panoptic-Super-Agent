/** Workspace-local durable routing. Bodies never enter the audit index or the PCS Session. */
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'

/** Authorization for a single address.
 * @param secret - Private lease.
 * @returns Stable hash used for lookup.
 */
export function digest(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

/** Persistent mailboxes shared by the local adapters and the owner. */
export class PeerBus {
  readonly db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY, secret TEXT, seen INTEGER, active INTEGER, port INTEGER);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, agent TEXT, context TEXT, state TEXT, updated INTEGER);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, kind TEXT, correlation TEXT, at INTEGER);
      CREATE TABLE IF NOT EXISTS bodies(id TEXT PRIMARY KEY, payload TEXT);
      CREATE TABLE IF NOT EXISTS mail(id TEXT, agent TEXT, state TEXT, PRIMARY KEY(id,agent));
      CREATE TABLE IF NOT EXISTS forwards(source TEXT, target TEXT, state TEXT, PRIMARY KEY(source,target));
      CREATE INDEX IF NOT EXISTS pending ON mail(agent,state);
      CREATE INDEX IF NOT EXISTS thread ON events(correlation);
    `)
  }

  /** Commit a synchronous mailbox change together with its audit records.
   * @param write - Operations on this workspace's database.
   */
  transact(write: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      write()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Replace the lease for a stopped adapter.
   * @param id - Address unique within this workspace.
   * @param token - Secret for this registration only.
   */
  register(id: string, token: string): void {
    if (!/^[a-z][a-z0-9-]{0,48}$/.test(id) || id === 'owner') throw new Error('invalid-address')
    this.transact(() => {
      const lease = this.db.prepare('INSERT INTO peers VALUES(?,?,?,1,NULL) ON CONFLICT(id) DO UPDATE SET '
        + 'secret=excluded.secret,seen=excluded.seen,active=1,port=NULL WHERE active=0 OR seen<?')
        .run(id, digest(token), Date.now(), Date.now() - 15000)
      if (!lease.changes) throw new Error('already-connected')
      const lost = this.db.prepare('SELECT sender,correlation FROM mail JOIN events USING(id) WHERE agent=? '
        + "AND state='running' AND kind IN ('task','query','broadcast')").all(id)
      for (const row of lost) this.send(id, String(row.sender), 'error', 'interrupted', String(row.correlation))
      this.db.prepare("UPDATE mail SET state='interrupted' WHERE agent=? AND state='running'").run(id)
      this.db.prepare("UPDATE sessions SET state='interrupted' WHERE agent=? AND state='running'").run(id)
    })
  }

  /** Renew a live lease.
   * @param token - Adapter bearer.
   * @returns The authenticated address.
   */
  authorize(token: string): string {
    const row = this.db.prepare('UPDATE peers SET seen=? WHERE active=1 AND secret=? RETURNING id').get(Date.now(), digest(token))
    if (typeof row?.id !== 'string') throw new Error('unknown-peer')
    return row.id
  }

  /** Publish an opaque body and its delivery records in the same transaction.
   * @param from - Authenticated address.
   * @param to - Target or broadcast wildcard.
   * @param type - Envelope kind.
   * @param payload - Unmodified UTF-8 text.
   * @param correlationId - Request group.
   * @returns Newly allocated event id.
   */
  send(from: string, to: string, type: string, payload: string, correlationId: string = randomUUID()): string {
    if (!['task', 'result', 'progress', 'query', 'broadcast', 'ack', 'error'].includes(type)
      || (to === '*') !== (type === 'broadcast') || Buffer.byteLength(payload) > 262144
      || !/^[a-z0-9-]{1,100}$/i.test(correlationId)) throw new Error('invalid-envelope')
    const id = randomUUID()
    this.db.exec('SAVEPOINT publish')
    try {
      this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)').run(id, from, to, type, correlationId, Date.now())
      const agents = this.db.prepare('SELECT id FROM peers WHERE active=1 AND seen>=?').all(Date.now() - 15000).map(row => String(row.id))
      if (from !== 'owner' && !agents.includes(from)) throw new Error('unknown-sender')
      const targets = to === '*' ? agents.filter(agent => agent !== from) : [to]
      const queuedReply = ['result', 'error', 'ack'].includes(type) && this.db.prepare('SELECT 1 FROM peers WHERE id=?').get(to)
      if (!queuedReply && (!targets.length || targets.some(agent => agent !== 'owner' && !agents.includes(agent)))) {
        throw new Error('unroutable')
      }
      this.db.prepare('INSERT INTO bodies VALUES(?,?)').run(id, payload)
      for (const agent of targets) {
        if (agent !== 'owner') this.db.prepare("INSERT INTO mail VALUES(?,?,'queued')").run(id, agent)
      }
      this.db.exec('RELEASE publish')
      return id
    } catch (error) {
      this.db.exec('ROLLBACK TO publish; RELEASE publish')
      throw error
    }
  }

  /** Deliver the owner's requested handoff from the source adapter.
   * @param token - Lease for the actual producer.
   */
  forward(token: string): void {
    const source = this.db.prepare('SELECT id FROM peers WHERE secret=? AND active=1').get(digest(token))
    if (!source) throw new Error('revoked')
    const next = this.db.prepare('SELECT source,target,correlation,payload FROM forwards JOIN events ON source=events.id '
      + "JOIN bodies USING(id) WHERE sender=? AND state='queued' ORDER BY forwards.rowid LIMIT 1").get(String(source.id))
    if (!next) return
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const updated = this.db.prepare("UPDATE forwards SET state='sent' WHERE source=? AND target=? AND state='queued'")
        .run(String(next.source), String(next.target))
      if (updated.changes) {
        this.send(this.authorize(token), String(next.target), 'query', String(next.payload), String(next.correlation))
      }
      this.db.exec('COMMIT')
    } catch {
      this.db.exec('ROLLBACK')
      this.db.prepare("UPDATE forwards SET state='failed' WHERE source=? AND target=?").run(String(next.source), String(next.target))
      this.send(this.authorize(token), 'owner', 'error', 'handoff-failed', String(next.correlation))
    }
  }

  /** Claim once. Unknown outcomes on crash must not silently execute twice.
   * @param agent - Authenticated mailbox owner.
   * @returns Oldest queued delivery or null.
   */
  take(agent: string) {
    const row = this.db.prepare("UPDATE mail SET state='running' WHERE rowid=(SELECT rowid FROM mail "
      + "WHERE agent=? AND state='queued' ORDER BY rowid LIMIT 1) RETURNING id").get(agent)
    if (!row) return null
    return this.db.prepare('SELECT id,sender AS "from",recipient AS "to",kind AS type,correlation AS correlationId,at,payload '
      + 'FROM events JOIN bodies USING(id) WHERE id=?').get(String(row.id))
  }

  /** Acknowledge only a delivery claimed by this identity.
   * @param agent - Authenticated mailbox owner.
   * @param id - Claimed event.
   */
  finish(agent: string, id: string): void {
    const result = this.db.prepare("UPDATE mail SET state='done' WHERE id=? AND agent=? AND state='running'").run(id, agent)
    if (!result.changes) throw new Error('not-claimed')
  }

  /** Listen only on loopback. A bearer identifies the sender.
   * @returns A listening HTTP server owned by the adapter.
   */
  async listen() {
    const server = createServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json')
      try {
        if (request.method !== 'POST' || request.headers.origin || !request.headers.authorization?.startsWith('Bearer ')) {
          throw new Error('not-authorized')
        }
        const agent = this.authorize(request.headers.authorization.slice(7))
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (url.pathname === '/take') return response.end(JSON.stringify(this.take(agent)))
        if (url.pathname === '/ack') {
          this.finish(agent, url.searchParams.get('id') ?? '')
          return response.end('{}')
        }
        if (url.pathname === '/health') return response.end('{}')
        if (url.pathname !== '/send') throw new Error('bad-route')
        let payload = ''
        request.setEncoding('utf8')
        for await (const part of request) {
          payload += String(part)
          if (payload.length > 262144) throw new Error('oversize')
        }
        const id = this.send(this.authorize(request.headers.authorization.slice(7)), url.searchParams.get('to') ?? '',
          url.searchParams.get('type') ?? '', payload, url.searchParams.get('correlationId') ?? undefined)
        response.end(JSON.stringify({ id }))
      } catch {
        response.writeHead(400).end(JSON.stringify({ error: 'delivery-failed' }))
      }
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { resolve() })
    })
    return server
  }

  /** Release SQLite after closing the listener. */
  close(): void { this.db.close() }
}
