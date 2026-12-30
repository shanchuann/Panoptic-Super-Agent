/** Private adapter process. Only the initial lease travels over IPC. */
import { z } from 'zod'
import { setTimeout as sleep } from 'node:timers/promises'
import { PeerBus, digest } from './peer-bus.ts'
import { discover, invoke, reviewCapable } from './peer-adapters.ts'

import { handleReview } from './peer-review.ts'
import { endpoint, openTool } from './peer-mcp.ts'

const setup = z.object({
  database: z.string(), id: z.string(), token: z.string(), tool: endpoint.optional(), executable: z.string().optional(),
})

async function serve({ database, id, token, tool, executable }: z.infer<typeof setup>) {
  const client = discover().find(item => item.id === id && item.file === executable)
  const connection = tool ? await openTool(tool) : undefined
  const run = (text: string, context: string | undefined, signal: AbortSignal) => {
    if (connection) return connection.invoke(text, signal)
    if (!client) throw new Error('missing-client')
    return invoke(client, text, context, signal)
  }
  if (!connection && !client) throw new Error('missing-client')
  const bus = new PeerBus(database)
  const server = await bus.listen()
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing-listener')
  const controller = new AbortController()
  const beat = setInterval(() => {
    try {
      bus.authorize(token)
    } catch {
      controller.abort()
    }
  }, 5000)
  try {
    bus.transact(() => {
      bus.authorize(token)
      bus.db.prepare('UPDATE peers SET port=? WHERE id=? AND secret=?').run(address.port, id, digest(token))
      if (!connection && reviewCapable(id)) bus.db.prepare('INSERT OR IGNORE INTO readonly_clients VALUES(?)').run(id)
    })
    process.send?.('ready')
    while (!controller.signal.aborted) {
      const authorized = bus.db.prepare('SELECT id FROM peers WHERE secret=? AND active=1').get(digest(token))
      if (!authorized) break
      const message = bus.take(id, token)
      if (!message) {
        await sleep(300)
        continue
      }
      const sender = String(message.from)
      const correlation = String(message.correlationId)
      const task = String(message.id)
      if (await handleReview(bus, token, correlation, task, String(message.payload), run, controller.signal)) continue
      if (['task', 'query', 'broadcast'].includes(String(message.type))) {
        const persistent = !connection && !correlation.startsWith('once-')
        const key = persistent ? id + '/' + sender : task
        const prior = bus.db.prepare('SELECT context FROM sessions WHERE id=?').get(key)?.context
        bus.db.prepare("INSERT OR REPLACE INTO sessions VALUES(?,?,?,'running',?)").run(key, id, prior ?? null, Date.now())
        let reply: Awaited<ReturnType<typeof run>> | undefined
        try {
          const output = await run(String(message.payload), typeof prior === 'string' ? prior : undefined, controller.signal)
          if (persistent && !output.handle || Buffer.byteLength(output.text) > 262144) throw new Error('invalid-response')
          reply = output
        } catch (error) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- The abort signal can change while the request runs.
          if (controller.signal.aborted) throw error
        }
        bus.transact(() => {
          bus.authorize(token)
          if (reply) {
            bus.send(id, sender, 'result', reply.text, correlation)
            bus.db.prepare("UPDATE sessions SET context=?,state='done',updated=? WHERE id=?")
              .run(persistent ? reply.handle ?? null : null, Date.now(), key)
          } else {
            bus.db.prepare("UPDATE sessions SET state='error',updated=? WHERE id=?").run(Date.now(), key)
            bus.send(id, sender, 'error', 'adapter-failed', correlation)
          }
          bus.finish(id, task)
        })
      } else {
        bus.finish(id, task)
      }
    }
  } finally {
    clearInterval(beat)
    server.close()
    server.closeAllConnections()
    bus.db.prepare('UPDATE peers SET seen=0 WHERE id=? AND secret=?').run(id, digest(token))
    bus.close()
    await connection?.close()
  }
}

process.once('message', (data: unknown) => {
  void serve(setup.parse(data)).catch(() => { process.exitCode = 1 })
})
