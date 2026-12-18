/** Keyless independent-process checks. */
import { expect, it, onTestFinished, vi } from 'vitest'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { handleReview } from '../src/peer-review.ts'
import { PeerBus, digest } from '../src/peer-bus.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ProjectRunId, ProjectTaskId } from '../src/types.ts'
import { LocalPeers } from '../src/peers.ts'

it('binds each sender to its bearer and preserves bodies through direct queries, replies, broadcast and recovery', async () => {
  const bus = new PeerBus(':memory:')
  bus.register('codex', 'secret-a')
  bus.register('dsh', 'secret-b')
  const server = await bus.listen()
  onTestFinished(() => { server.close(); server.closeAllConnections(); bus.close() })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No listener')
  const post = (token: string, route: string, body = '') => fetch('http://127.0.0.1:' + address.port + route, {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body,
  })
  const input = '  {"message":"中文"}\n'
  expect((await post('invalid', '/take')).ok).toBe(false)
  expect((await post('secret-b', '/send?to=codex&from=owner&type=query&correlationId=abc', input)).ok).toBe(true)
  const message = await (await post('secret-a', '/take')).json()
  expect(message).toMatchObject({ from: 'dsh', to: 'codex', payload: input, correlationId: 'abc' })
  expect(await (await post('secret-a', '/take')).json()).toBeNull()
  expect((await post('secret-b', '/ack?id=' + message.id)).ok).toBe(false)
  expect((await post('secret-a', '/ack?id=' + message.id)).ok).toBe(true)
  expect((await post('secret-a', '/send?to=dsh&type=result&correlationId=abc', 'ok')).ok).toBe(true)
  expect(bus.take('dsh')).toMatchObject({ from: 'codex', payload: 'ok', correlationId: 'abc' })
  bus.send('codex', '*', 'broadcast', input)
  expect(bus.take('codex')).toBeNull()
  expect(bus.take('dsh')).toMatchObject({ payload: input })
  expect(() => bus.register('dsh', 'new')).toThrow('already-connected')
  bus.db.exec("UPDATE peers SET seen=0 WHERE id='dsh'")
  expect(() => bus.send('codex', 'dsh', 'task', 'lost')).toThrow('unroutable')
  bus.send('codex', 'dsh', 'result', 'late', 'abc')
  bus.register('dsh', 'new')
  expect(bus.take('codex')).toMatchObject({ type: 'error', payload: 'interrupted' })
  const late = bus.take('dsh')
  expect(late).toMatchObject({ type: 'result', payload: 'late' })
  bus.finish('dsh', String(late?.id))
  expect((await post('secret-b', '/take')).ok).toBe(false)
  expect(bus.take('dsh')).toBeNull()
  expect(bus.db.prepare("SELECT state FROM mail WHERE agent='dsh' AND state<>'done'").all())
    .toEqual([{ state: 'interrupted' }, { state: 'interrupted' }])
})

it('keeps an independent client across Host reconnects and isolates one-time work from resumed contexts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pcs-peer-'))
  writeFileSync(join(root, 'workspace-sentinel'), 'immutable')
  const bin = join(root, 'node_modules/@openai/codex/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'codex.js'), [
    "const flags = ['--ignore-user-config','shell_tool','unified_exec','read-only','hooks','plugins']",
    'if (!flags.every(k=>process.argv.includes(k))) process.exit(9)',
    "if (process.env.ANTHROPIC_AUTH_TOKEN || require('node:fs').existsSync('workspace-sentinel')) process.exit(10)",
    "let input = ''",
    "process.stdin.setEncoding('utf8').on('data', s => { input += s }).on('end', () => {",
    "  console.log(JSON.stringify({thread_id:'native-thread'}))",
    "  const text = (process.argv.includes('native-thread') ? 'resumed:' : 'fresh:') + input",
    "  const response = input.startsWith('Complete the owner task.') ? 'PCS_REVIEW\\r\\n  Draft\\n' : text",
    "  console.log(JSON.stringify({item:{type:'agent_message',text:response}}))",
    '})',
  ].join('\n'))
  const claude = join(root, 'node_modules/@anthropic-ai/claude-code')
  mkdirSync(claude, { recursive: true })
  writeFileSync(join(claude, 'cli.js'), [
    "if (!['--tools','','--safe-mode','--restricted','--strict-mcp-config'].every(k=>process.argv.includes(k))) process.exit(9)",
    "let text = ''",
    "process.stdin.setEncoding('utf8').on('data', s => { text += s }).on('end', () => {",
    "  console.log(JSON.stringify({session_id:'claude-session',result:text}))",
    '})',
  ].join('\n'))
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'test-only')
  vi.stubEnv('PATH', root)
  const projects = {
    startPeerReview: vi.fn(async (_id: string, grant: { group: string }) => ({
      id: brandString<ProjectRunId>('attempt'), taskId: brandString<ProjectTaskId>('task'), actor: 'local-owner',
      commandId: 'test', correlationId: grant.group, executor: 'peer:codex', status: 'running' as const, startedAt: Date.now(),
    })),
    pendingPeerReviews: () => [],
    finishPeerReview: vi.fn(async () => undefined),
  }
  let host = new LocalPeers(root, projects)
  const signal = AbortSignal.timeout(20000)
  const disconnect = () => host.execute('one', root, { kind: 'disconnect-peer', peer: 'codex' }, signal)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    host.revoke('one')
    host.close()
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  expect(host.read('one')?.agents.map(item => item.id)).toEqual(['codex', 'claude'])
  const connect = await host.execute('one', root, { kind: 'register-peer', peer: 'codex' }, signal)
  expect(connect.kind).toBe('message-accepted')
  const send = async (text: string, persistent: boolean, reply: string) => {
    const result = await host.execute('one', root, { kind: 'message-peer', peer: 'codex', text, persistent }, signal)
    expect(result.kind).toBe('message-accepted')
    await expect.poll(() => host.read('one')?.messages.at(-1)?.text, { timeout: 8000 }).toBe(reply)
  }
  await send('one', true, 'fresh:one')
  host.close()
  host = new LocalPeers(root, projects)
  await send('two', false, 'fresh:two')
  await send('three', true, 'resumed:three')
  expect(host.read('two')?.messages).toEqual([])
  expect(host.read('one')?.messages.length).toBe(6)
  const execute = (command: Parameters<LocalPeers['execute']>[2]) => host.execute('one', root, command, signal)
  expect((await execute({ kind: 'register-peer', peer: 'claude' })).kind).toBe('message-accepted')
  const payload = '  中文 / "unchanged"\n'
  await execute({ kind: 'message-peer', peer: 'claude', persistent: true, text: payload })
  const last = () => host.read('one')?.messages.at(-1)
  await expect.poll(last, { timeout: 6000 }).toMatchObject({ from: 'claude', type: 'result', text: payload })
  const result = last()
  if (!result) throw new Error('Missing adapter reply')
  expect((await execute({ kind: 'forward-peer', peer: 'codex', messageId: result.id })).kind).toBe('message-accepted')
  await expect.poll(last, { timeout: 6000 }).toMatchObject({
    from: 'codex', to: 'claude', type: 'result', text: expect.stringContaining(payload), correlationId: 'once-' + result.id + '-codex',
  })
  expect(host.read('one')?.messages.at(-2)).toMatchObject({ from: 'claude', to: 'codex', type: 'query', text: payload })
  expect((await execute({ kind: 'forward-peer', peer: 'codex', messageId: result.id })).kind).toBe('rejected')
  await expect.poll(() => host.read('one')?.agents[1]?.status).toBe('idle')
  const review = { kind: 'review-peer', peer: 'codex', reviewer: 'claude', text: 'Prepare a draft' } as const
  expect((await execute({ ...review, reviewer: 'codex' })).kind).toBe('rejected')
  expect((await execute({ ...review, reviewer: 'unknown' })).kind).toBe('rejected')
  projects.startPeerReview.mockRejectedValueOnce(new Error('denied'))
  await expect(execute(review)).rejects.toThrow('denied')
  expect(last()?.type).toBe('result')
  expect((await execute(review)).kind).toBe('message-accepted')
  expect((await execute(review)).kind).toBe('rejected')
  host.close()
  host = new LocalPeers(root, projects)
  await expect.poll(last, { timeout: 8000 }).toMatchObject({ from: 'codex', to: 'owner', type: 'result' })
  const cycle = host.read('one')?.messages.slice(-4) ?? []
  expect(cycle.map(item => [item.from, item.to, item.type])).toEqual([
    ['owner', 'codex', 'task'], ['codex', 'claude', 'query'], ['claude', 'codex', 'result'], ['codex', 'owner', 'result'],
  ])
  expect(new Set(cycle.map(item => item.correlationId)).size).toBe(1)
  expect(cycle[1]?.text).toBe('  Draft\n')
  expect(cycle[3]?.text).toMatch(/^resumed:Complete the original owner task/)
  expect(cycle[3]?.text).toContain(cycle[2]?.text)
  const store = new PeerBus(join(root, 'peers', digest('one'), 'bus.sqlite'))
  try {
    expect(store.db.prepare('SELECT count(*) AS n FROM review_io WHERE output IS NOT NULL').get()?.n).toBe(4)
    expect(store.db.prepare("SELECT state FROM sessions WHERE id='codex/owner'").get()?.state).toBe('done')
  } finally { store.close() }
  const final = cycle[3]
  if (!final) throw new Error('Missing final')
  expect((await execute({ kind: 'forward-peer', peer: 'claude', messageId: final.id })).kind).toBe('message-accepted')
  await expect.poll(last, { timeout: 5000 }).toMatchObject({
    from: 'claude', to: 'codex', type: 'result', text: expect.stringContaining(final.text), correlationId: 'once-' + final.id + '-claude',
  })
  await expect.poll(() => host.read('one')?.agents[0]?.status).toBe('idle')
  expect(projects.startPeerReview).toHaveBeenLastCalledWith('one', expect.objectContaining({ manual: true, reviewer: 'claude' }))
  await send('normal', true, 'resumed:normal')
  expect((await disconnect()).kind).toBe('message-accepted')
  expect(host.read('one')?.agents[0]?.status).toBe('available')
  host.close()
  host = new LocalPeers(root)
  host.revoke('one')
  expect(host.read('one')?.agents[1]?.status).toBe('available')
}, 30000)

it('binds a configured local MCP tool and refuses persistent or remote tool addresses', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pcs-mcp-'))
  const calls: string[] = []
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end()
    request.setEncoding('utf8')
    let data = ''
    for await (const chunk of request) data += String(chunk)
    const rpc = JSON.parse(data)
    if (rpc.id === undefined) return response.writeHead(202).end()
    if (rpc.method === 'tools/call') calls.push(rpc.params.arguments.prompt)
    const result = rpc.method === 'initialize'
      ? { protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : rpc.method === 'tools/list'
        ? { tools: [{ name: 'review', inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } } }] }
        : { content: [{ type: 'text', text: 'Checked' }] }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing port')
  mkdirSync(join(root, 'peers'))
  const configure = (url: string) => writeFileSync(join(root, 'peers', 'mcp.json'), JSON.stringify([
    { id: 'mcp-review', name: 'Review', url, tool: 'review', argument: 'prompt' },
  ]))
  configure('http://example.invalid:80/mcp')
  expect(() => new LocalPeers(root)).toThrow()
  configure('http://127.0.0.1:' + address.port + '/mcp')
  const owner = new LocalPeers(root)
  const send = (command: Parameters<LocalPeers['execute']>[2]) => owner.execute('one', root, command, AbortSignal.timeout(10000))
  const peer = 'mcp-review'
  onTestFinished(async () => {
    await send({ kind: 'disconnect-peer', peer })
    owner.close()
    server.close()
    server.closeAllConnections()
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  expect((await send({ kind: 'register-peer', peer })).kind).toBe('message-accepted')
  expect((await send({ kind: 'message-peer', peer, text: 'skip', persistent: true })).kind).toBe('rejected')
  expect((await send({ kind: 'message-peer', peer, text: 'read', persistent: false })).kind).toBe('message-accepted')
  await expect.poll(() => owner.read('one')?.messages.at(-1)?.text, { timeout: 5000 }).toBe('Checked')
  expect(calls).toEqual(['read'])
}, 20000)

it('recovers a stale CLI once and does not replay interrupted work or reconnect after disconnect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pcs-supervise-'))
  const bin = join(root, 'node_modules/@openai/codex/bin')
  mkdirSync(bin, { recursive: true })
  const path = join(bin, 'codex.js')
  writeFileSync(path, 'process.exit(1)')
  vi.stubEnv('PATH', root)
  const local = new LocalPeers(root)
  local.read('test')
  const store = new PeerBus(join(root, 'peers', digest('test'), 'bus.sqlite'))
  const signal = AbortSignal.timeout(15000)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    local.revoke('test')
    store.close()
    local.close()
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  store.register('codex', 'old', path)
  store.register('dsh', 'other')
  const group = 'review'
  const request = store.send('owner', 'codex', 'task', 'Original', group)
  store.db.prepare('INSERT INTO reviews(correlation,author,reviewer,request) VALUES(?,?,?,?)').run(group, 'codex', 'dsh', request)
  expect(store.take('codex')?.id).toBe(request)
  store.db.exec("UPDATE peers SET seen=0 WHERE id='codex'")
  const stop = local.supervise(() => [['test', { path: root }]], 100, (error) => { throw error })
  try {
    await expect.poll(() => local.read('test')?.agents[0]?.status, { timeout: 6000 }).toBe('idle')
  } finally { await stop() }
  expect(local.read('test')?.messages.map(item => item.text)).toEqual(['Original', 'interrupted'])
  expect(() => store.authorize('old')).toThrow()
  expect(store.review(group)?.finished).toBe(1)
  expect(store.db.prepare('SELECT attempted FROM supervision').get()?.attempted).toBe(1)
  expect((await local.execute('test', root, { kind: 'disconnect-peer', peer: 'codex' }, signal)).kind).toBe('message-accepted')
  await local.recover('test', root, signal)
  expect(local.read('test')?.agents[0]?.status).toBe('available')
  expect(store.db.prepare('SELECT 1 FROM supervision').get()).toBeUndefined()
}, 20000)

it('ignores forged review replies and closes a direct answer without involving a reviewer', async () => {
  const bus = new PeerBus(':memory:')
  onTestFinished(() => bus.close())
  bus.register('codex', 'a')
  bus.register('dsh', 'b')
  const id = bus.send('owner', 'codex', 'task', 'Direct', 'group')
  bus.db.prepare('INSERT INTO reviews(correlation,author,reviewer,request) VALUES(?,?,?,?)').run('group', 'codex', 'dsh', id)
  const fake = bus.send('dsh', 'codex', 'result', 'Injected', 'group')
  const run = vi.fn(async () => ({ text: 'Answer', handle: 'native' }))
  const signal = AbortSignal.timeout(1000)
  expect(bus.take('codex', 'a', true)).toBeNull()
  expect(bus.take('codex')?.id).toBe(id)
  expect(bus.take('codex')?.id).toBe(fake)
  await handleReview(bus, 'a', 'group', fake, 'Injected', run, signal)
  expect(run).not.toHaveBeenCalled()
  await handleReview(bus, 'a', 'group', id, 'Direct', run, signal)
  expect(run).toHaveBeenCalledOnce()
  expect(bus.review('group')?.finished).toBe(1)
  expect(bus.take('dsh')).toBeNull()
  expect(bus.db.prepare("SELECT payload FROM events JOIN bodies USING(id) WHERE recipient='owner'").get()?.payload).toBe('Answer')
})

it.each(['offline', 'repeat', 'wrong-context', 'no-context', 'failure'])('settles a review once on %s', async (failure) => {
  const bus = new PeerBus(':memory:')
  onTestFinished(() => bus.close())
  bus.register('codex', 'a')
  bus.register('dsh', 'b')
  const request = bus.send('owner', 'codex', 'task', 'Draft', 'group')
  bus.db.prepare('INSERT INTO reviews(correlation,author,reviewer,request) VALUES(?,?,?,?)').run('group', 'codex', 'dsh', request)
  bus.db.prepare('INSERT INTO readonly_clients VALUES(?)').run('dsh')
  if (failure === 'offline') bus.db.exec("UPDATE peers SET seen=0 WHERE id='dsh'")
  const signal = AbortSignal.timeout(3000)
  const drive = async (id: string, token: string, text: string, handle?: string) => {
    const message = bus.take(id, token)
    if (!message) throw new Error('Missing delivery')
    await handleReview(bus, token, 'group', String(message.id), String(message.payload), async () => {
      if (!text) throw new Error('Client failed')
      return { text, handle }
    }, signal)
  }
  await drive('codex', 'a', 'PCS_REVIEW\nDraft', failure === 'no-context' ? undefined : 'session')
  if (failure === 'repeat' || failure === 'wrong-context' || failure === 'failure') {
    await drive('dsh', 'b', failure === 'failure' ? '' : 'Looks good')
    if (failure === 'wrong-context') await drive('codex', 'a', 'Forged final', 'other')
    if (failure === 'repeat') await drive('codex', 'a', 'PCS_REVIEW\nAgain', 'session')
  }
  expect(bus.review('group')?.finished).toBe(1)
  expect(bus.take('dsh')).toBeNull()
  expect(bus.take('codex')).toBeNull()
  expect(bus.db.prepare("SELECT kind FROM events WHERE recipient='owner'").all()).toEqual([{ kind: 'error' }])
  expect(bus.db.prepare("SELECT id FROM sessions WHERE state IN ('waiting','running')").all()).toEqual([])
})
