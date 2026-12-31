/** Append-only formal evidence. No credentials, prompt text or authenticated URLs in process diagnostics. */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, realpath, rename } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseline, limitMs, order, profileHash, protocolHash, registration, route } from './protocol.mjs'

export function hash(data) {
  return createHash('sha256').update(data).digest('hex')
}

export async function runnerHash() {
  const root = dirname(fileURLToPath(import.meta.url))
  const names = (await readdir(root)).filter(name => /\.(mjs|cjs|ps1|yml)$/.test(name) && !name.endsWith('.test.mjs')).sort()
  const digests = await Promise.all(names.map(async name => [name, hash(await readFile(join(root, name)))]))
  for (const name of ['zstd.ts', 'zstd-private-decoder.ts', 'zstd-public-decoder.ts']) {
    const file = new URL('../../../../packages/session/session-persistence-jsonl/src/' + name, import.meta.url)
    digests.push([name, hash(await readFile(file))])
  }
  return hash(JSON.stringify(digests))
}

export async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

export async function directory(path) {
  const stats = await lstat(path)
  assert.ok(stats.isDirectory() && !stats.isSymbolicLink() && relative(resolve(path), await realpath(path)) === '',
    'Expected a physical evidence directory')
  return path
}

export function separate(parent, path) {
  const name = relative(resolve(parent), resolve(path))
  return isAbsolute(name) || name === '..' || name.startsWith('..' + sep)
}

export async function regular(path, max = 8 * 1024 * 1024) {
  const info = await lstat(path)
  assert.ok(relative(resolve(path), await realpath(path)) === '', 'Indirect evidence path')
  assert.ok(info.isFile() && info.nlink === 1 && !info.isSymbolicLink() && info.size <= max,
    'Expected a bounded, unlinked evidence file')
  return readFile(path)
}

export async function json(path) {
  return JSON.parse((await regular(path)).toString('utf8'))
}

export async function save(path, content) {
  const handle = await open(path, 'wx')
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function record(path, data) {
  await save(path, JSON.stringify(data, null, 2) + '\n')
}

export async function configuration() {
  return { baseline, registration, protocolHash, profileHash, runner: await runnerHash(), route, limitMs }
}

export function safeText(text) {
  return text.replace(/https?:\/\/[^\s"'<>]+\?[^\s"'<>]+/gi, '[private URL]')
    .replace(/(?:bearer\s+|(?:sk|gho|ghp|ghs)[_-]|github_pat_)[a-z0-9_.-]{6,}/gi, '[private value]')
    .replace(/(?:authorization|cookie|password|api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*[^\n\r]+/gi, '[private field]')
}

export async function seal(directoryPath, checking = false) {
  const files = Object.create(null)
  for (const entry of (await readdir(directoryPath, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (checking && (entry.name === 'seal.json' || entry.name === 'score.json')) continue
    assert.ok(entry.name !== 'seal.json' && entry.name !== 'score.json', 'Execution cannot contain a grade')
    assert.ok(entry.isFile(), 'Unexpected evidence entry')
    files[entry.name] = hash(await regular(join(directoryPath, entry.name), 64 * 1024 * 1024))
  }
  return { ...files }
}

// The execution seal is immutable. A subsequent grade is pinned to that seal and the independent blind lock.
export async function saveGrade(root, sheet, lockSha256) {
  const evidence = await verifySeal(root)
  assert.match(lockSha256, /^[a-f0-9]{64}$/)
  const file = join(root, 'score.json')
  const grade = { execution: hash(JSON.stringify(evidence)), lockSha256, scoreSha256: hash(sheet),
    sheet: JSON.parse(sheet.toString('utf8')) }
  grade.content = hash(JSON.stringify(grade.sheet))
  if (await exists(file)) assert.deepEqual(await json(file), grade, 'A different grade is already archived')
  else await record(file, grade)
}

export async function verifySeal(root) {
  await directory(root)
  const locked = await json(join(root, 'seal.json'))
  assert.deepEqual(await seal(root, true), locked, 'Evidence changed after the result was recorded')
  const score = join(root, 'score.json')
  if (await exists(score)) {
    const grade = await json(score)
    assert.equal(grade.execution, hash(JSON.stringify(locked)))
    assert.match(grade.lockSha256, /^[a-f0-9]{64}$/)
    assert.match(grade.scoreSha256, /^[a-f0-9]{64}$/)
    assert.equal(grade.content, hash(JSON.stringify(grade.sheet)), 'Archived score changed')
  }
  return locked
}

// A process death deliberately leaves the lock visible. Never infer permission to reissue a prompt.
export async function exclusive(root, action) {
  await directory(root)
  const history = join(root, 'm5-attempts')
  await mkdir(history, { recursive: true })
  await directory(history)
  const path = join(history, 'running.json')
  const run = randomUUID()
  await record(path, { run, pid: process.pid, openedAt: new Date().toISOString() })
  try {
    return await action(history, run)
  } finally {
    assert.equal((await json(path)).run, run, 'Controller lock changed')
    await rename(path, join(history, run + '.closed.json'))
  }
}

export async function progress(root) {
  const completed = []
  let pending
  for (const id of order) {
    const folder = join(root, id)
    if (!await exists(folder)) {
      pending ??= { id, state: 'ready' }
      continue
    }
    assert.ok(!pending, 'An earlier trial has no final receipt. Resolve the gap before continuing.')
    await directory(folder)
    if (!await exists(join(folder, 'seal.json'))) {
      pending = { id, state: await exists(join(folder, 'started.json')) ? 'interrupted' : 'preparing' }
      continue
    }
    const execution = await verifySeal(folder)
    assert.ok(['preparing.json', 'started.json', 'ended.json', 'frozen-prompts.json', 'build.json', 'observation.json',
      'final.patch'].every(name => Object.hasOwn(execution, name)), 'Incomplete execution evidence')
    const start = await json(join(folder, 'started.json'))
    const row = await json(join(folder, 'observation.json'))
    for (const field of ['id', 'baseline', 'registration', 'protocolHash', 'runner', 'profileHash', 'receipt',
      'startedAt', 'leadHash', 'permission', 'limitMs']) assert.equal(start[field], row[field])
    assert.deepEqual(start.route, route)
    assert.deepEqual(row.route, route)
    assert.ok(start.registration === registration && start.profileHash === profileHash && start.limitMs === limitMs
      && start.permission === 'workspace-write' && /^[a-f0-9]{64}$/.test(start.runner))
    assert.equal(typeof row.invalidProtocol, 'boolean')
    assert.ok(row.failed || (row.outcome === 'ended' && !row.invalidProtocol && !row.problems.length))
    assert.ok(row.id === id && row.baseline === baseline && row.protocolHash === protocolHash
      && typeof row.failed === 'boolean' && typeof row.outcome === 'string' && row.startedAt && row.endedAt)
    completed.push(row)
    if (row.invalidProtocol) pending = { id, state: 'invalid-protocol' }
  }
  return { completed, pending }
}
