/** Offline data operations only use independent synthetic PCS homes. */
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { expect, it, onTestFinished } from 'vitest'
import { openStandaloneHome, requireRestoredHome, runLocalData } from '../src/local-data.ts'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { previewSessionUpgrade } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { prepareWebStoragePreview } from '@deepseek-ai/dsh-web-app'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'pcs-data-spec-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'source')
  const snapshot = join(root, 'snapshot')
  const restored = join(root, 'restored')
  const report = join(root, 'diagnostics.json')
  const unit = 'storages/project.json'
  const session = 'sessions/group/session-one/session.v4.jsonl'
  const project = JSON.stringify({ unit: { name: 'project', version: 1 }, tables: { projects: { example: { sessionId: 'session-one', createdAt: 0, tasks: [], title: 'Private test title' } } } })
  const event = JSON.stringify({ type: 'header', version: 4 }) + '\n'
  await mkdir(join(home, 'storages'), { recursive: true })
  await mkdir(join(home, 'sessions/group/session-one'), { recursive: true })
  await mkdir(join(home, 'profiles/web'), { recursive: true })
  await writeFile(join(home, unit), project)
  await writeFile(join(home, session), event)
  await writeFile(join(home, 'profiles/web/settings.json'), 'NOT PROJECT DATA')
  await writeFile(join(home, 'storages/credentials.json'), 'NOT PROJECT DATA')
  await writeFile(join(home, '.env'), 'NOT PROJECT DATA')
  const run = (...args: string[]) => runLocalData(args, home, '1.0.0')
  return { home, snapshot, restored, report, run, project, unit, session, event }
}

it('previews a stopped local home and verifies every restored byte without transferring settings or credentials', async () => {
  const { run, snapshot, restored, project, session, event, unit, home } = await fixture()
  const before = await readdir(home)
  const plan = await run('inspect')
  expect(plan).toMatchObject({ files: 2, sessions: 1 })
  expect(await readdir(home)).toEqual(before)
  const result = await run('backup', snapshot)
  expect(result).toMatchObject({ files: 2, sessions: 1 })
  expect(JSON.stringify(result)).not.toContain('Private')
  expect(JSON.stringify(result)).not.toContain(home)
  await expect(run('verify', snapshot)).resolves.toMatchObject({ files: 2, sessions: 1 })
  await expect(run('restore', snapshot, restored)).resolves.toMatchObject({ files: 2, sessions: 1 })
  expect(await readFile(join(restored, unit), 'utf8')).toBe(project)
  expect(await readFile(join(restored, session), 'utf8')).toBe(event)
  for (const path of ['.env', 'profiles/web/settings.json', 'storages/credentials.json']) {
    expect(existsSync(join(restored, path))).toBe(false)
    expect(await readFile(join(home, path), 'utf8')).toBe('NOT PROJECT DATA')
  }
  await expect(run('restore', snapshot, restored)).rejects.toMatchObject({ code: 'destination-exists' })
  await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'destination-exists' })
  await expect(run('backup', join(home, 'copy'))).rejects.toMatchObject({ code: 'overlap' })
  expect(await readFile(join(restored, unit), 'utf8')).toBe(project)
})

it('keeps a snapshot and its data directory closed to standalone writers and nested backups', async () => {
  const { run, snapshot, restored } = await fixture()
  const original = await run('backup', snapshot)
  for (const path of [snapshot, join(snapshot, 'data')]) {
    const before = await readdir(path)
    await expect(openStandaloneHome(path)).rejects.toMatchObject({ code: 'snapshot-home' })
    await expect(runLocalData(['backup', restored], path, '1.0.0')).rejects.toMatchObject({ code: 'snapshot-home' })
    expect(await readdir(path)).toEqual(before)
  }
  await expect(run('verify', snapshot)).resolves.toEqual(original)
  expect(existsSync(restored)).toBe(false)
})

it('keeps an unfinished backup closed and diagnoses the recovery action without writing into it', async () => {
  const { snapshot, report } = await fixture()
  const data = join(snapshot, 'data')
  await mkdir(data, { recursive: true })
  await writeFile(join(snapshot, '.pcs-backup-pending'), 'not ready')
  await expect(requireRestoredHome(data)).rejects.toMatchObject({ code: 'snapshot-home' })
  await expect(runLocalData(['diagnose', report], snapshot, '1.0.0')).resolves.toMatchObject({ status: 'snapshot-home' })
  const text = await readFile(report, 'utf8')
  expect(text).toContain('restore')
  expect(text).not.toContain(snapshot)
  expect(await readdir(data)).toEqual([])
})

it('reports a busy database without publishing a partial inventory or private paths', async () => {
  const { home, run, report } = await fixture()
  await writeFile(join(home, 'storages/memory.sqlite-wal'), 'busy')
  await expect(run('diagnose', report)).resolves.toMatchObject({ status: 'busy', files: 0, sessions: 0 })
  const text = await readFile(report, 'utf8')
  expect(text).toContain('Close PCS')
  expect(text).not.toContain(home)
  expect(text).not.toContain('Private test title')
})

it('rejects a changed snapshot before any destination exists and requires the matching release to restore', async () => {
  const { home, snapshot, restored, run, unit, project } = await fixture()
  await run('backup', snapshot)
  await expect(runLocalData(['restore', snapshot, restored], home, '2.0.0')).rejects.toMatchObject({ code: 'release-mismatch' })
  await writeFile(join(snapshot, 'data', unit), project + ' ')
  await expect(run('verify', snapshot)).rejects.toMatchObject({ code: 'damaged' })
  await expect(run('restore', snapshot, restored)).rejects.toMatchObject({ code: 'damaged' })
  expect(existsSync(restored)).toBe(false)
  expect(await readFile(join(home, unit), 'utf8')).toBe(project)
})

it('rejects an active database or incomplete source instead of creating a partial backup', async () => {
  const { home, snapshot, run } = await fixture()
  await writeFile(join(home, 'storages/memory.sqlite-wal'), 'busy')
  await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'busy' })
  expect(existsSync(snapshot)).toBe(false)
})

it('refuses incomplete restores at startup and never uses them as backup inputs', async () => {
  const { home, run, report, snapshot } = await fixture()
  await writeFile(join(home, '.pcs-restore-pending'), 'interrupted')
  await expect(requireRestoredHome(home)).rejects.toMatchObject({ code: 'interrupted' })
  await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'interrupted' })
  expect(existsSync(snapshot)).toBe(false)
  await expect(run('diagnose', report)).resolves.toMatchObject({ status: 'interrupted' })
  expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({ status: 'interrupted', files: 0 })
})

it('refuses an unfinished snapshot or an added file even with a readable manifest', async () => {
  const { run, snapshot, restored } = await fixture()
  await run('backup', snapshot)
  await writeFile(join(snapshot, 'data', 'extra.txt'), 'not registered')
  await expect(run('restore', snapshot, restored)).rejects.toMatchObject({ code: 'damaged' })
  expect(existsSync(restored)).toBe(false)
  await writeFile(join(snapshot, 'manifest.json'), '{')
  await expect(run('verify', snapshot)).rejects.toMatchObject({ code: 'damaged' })
})

it('counts only recorded project failures without copying input text, identifiers, paths or grants', async () => {
  const { home, run, report, unit } = await fixture()
  const canary = 'PRIVATE-TEST-PROJECT-FIELD'
  const fault = {
    title: canary, sessionId: canary, createdAt: 1,
    audit: [
      { action: 'model/request', model: { kind: 'request', outcome: 'failed', provider: canary } },
      { action: 'model/request', model: { kind: 'request', outcome: 'completed' }, reason: canary },
      { action: 'model/request', model: { kind: 'request', outcome: 'cancelled' } },
      { action: 'plan-review.declined', target: canary },
      { action: 'worker.test', reason: JSON.stringify({ status: 'rejected', code: 'SANDBOX_UNSUPPORTED_POLICY' }) },
      { action: 'worker.test', reason: JSON.stringify({ status: 'rejected', code: 'SANDBOX_UNAVAILABLE' }) },
      { action: 'worker.test', reason: JSON.stringify({ status: 'rejected', code: canary }) },
      { action: 'worker.test', reason: JSON.stringify({ status: 'failed', exitCode: 1, stdout: canary }) },
      { action: 'worker.test', reason: JSON.stringify({ status: 'cancelled', exitCode: 1 }) },
      { action: 'worker.test', reason: JSON.stringify({ status: 'timeout', exitCode: 1 }) },
      { action: 'worker.test', reason: JSON.stringify({
        status: 'passed', exitCode: 0, mode: 'read-only', enforcement: 'full', timedOut: false, aborted: false,
        command: canary, stdout: canary, stderr: '', durationMs: 4,
      }) },
      { action: 'worker.test', reason: canary },
      { action: 'unrelated', reason: 'SANDBOX_UNSUPPORTED_POLICY' },
    ],
    runs: [{ status: 'limit_stopped', checkpoint: { approvals: [canary] } }, { status: 'failed', reason: 'interrupted' },
      { status: 'cancelled', reason: 'user' }],
    operations: [
      { tool: 'write', state: 'failed', target: canary, authorization: canary },
      { tool: 'edit', state: 'failed', reason: 'not-dispatched' },
      { tool: 'write', state: 'committed', resultValue: canary },
      { tool: 'write', state: 'executing' }, { tool: 'shell', state: 'unknown', argsHash: canary },
    ],
  }
  await writeFile(join(home, unit), JSON.stringify({
    unit: { name: 'project', version: 1 }, tables: { projects: { [canary]: fault, ok: { sessionId: 'second', createdAt: 2, audit: [], runs: [], operations: [] } } },
  }))
  const original = await run('inspect')
  const result = await run('diagnose', report)
  expect(result.status).toBe('ready')
  expect(result).not.toHaveProperty('digest')
  expect(await run('inspect')).toEqual(original)
  const text = await readFile(report, 'utf8')
  const value = JSON.parse(text) as { projectHistory: { projects: number; signals: { code: string; count: number; action: string }[] } }
  expect(value.projectHistory?.projects).toBe(2)
  const { signals } = value.projectHistory
  expect(signals.every(item => Object.keys(item).sort().join() === 'action,code,count' && item.action.length > 12)).toBe(true)
  expect(signals).toHaveLength(12)
  expect(Object.fromEntries(signals.map(item => [item.code, item.count]))).toEqual({
    'model-failed': 1, 'sandbox-unavailable': 2, 'test-rejected': 1, 'test-unknown': 1,
    'plan-declined': 1, 'limit-reached': 1, 'run-interrupted': 1, 'operation-unresolved': 2, 'write-failed': 1,
    'test-nonzero': 1, 'test-cancelled': 1, 'test-timeout': 1,
  })
  for (const raw of [home, unit, canary, original.digest!, 'authorization', 'argsHash', 'sessionId']) {
    expect(text).not.toContain(raw)
    expect(JSON.stringify(result)).not.toContain(raw)
  }
})

it('counts only recorded worker scope denials without exposing requests or tool names', async () => {
  const { home, run, report, unit } = await fixture()
  const canary = 'PRIVATE-TEST-PROJECT-FIELD'
  const audit = [
    { action: 'authority.denied', target: canary, reason: 'worker-scope-denied' },
    { action: 'authority.denied', target: canary, reason: 'worker-scope-denied' },
    { action: 'authority.denied', target: canary, reason: canary },
    { action: 'unrelated', target: canary, reason: 'worker-scope-denied' },
  ]
  await writeFile(join(home, unit), JSON.stringify({
    unit: { name: 'project', version: 1 }, tables: { projects: { example: { sessionId: canary, createdAt: 1, audit } } },
  }))
  const before = await run('inspect')
  await expect(run('diagnose', report)).resolves.toMatchObject({ status: 'ready' })
  expect(await run('inspect')).toEqual(before)
  const text = await readFile(report, 'utf8')
  expect(text).not.toContain(canary)
  expect(JSON.parse(text)).toMatchObject({ projectHistory: {
    projects: 1, signals: [{
      code: 'worker-scope-denied', count: 2,
      action: 'Check the assigned Worker and its permitted source or test. The blocked request did not run.',
    }],
  } })
})

it('recognizes a versioned project row and ignores deletion receipts and unrelated storage units', async () => {
  const { home, report, unit, run } = await fixture()
  const root = join(home, 'storages/project')
  await mkdir(join(root, 'projects'), { recursive: true })
  await mkdir(join(root, 'deletions'))
  await rename(join(home, unit), join(home, 'original-unit'))
  const content = JSON.stringify({ version: 1, record: { sessionId: 'one', createdAt: 0, operations: [{ state: 'unknown', tool: 'write' }] } })
  await writeFile(join(root, 'projects', 'example.json'), content)
  await writeFile(join(root, 'deletions', 'removed.json'), content)
  await writeFile(join(home, 'storages', 'workspace.json'), content)
  await run('diagnose', report)
  expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({
    status: 'ready', projectHistory: { projects: 1, signals: [{ code: 'operation-unresolved', count: 1 }] },
  })
})

it.each([
  ['not JSON', 'project-damaged'],
  ['{"unit":{"name":"project","version":1},"tables":{"projects":{"owner":{}}}}', 'project-damaged'],
  ['{"unit":{"name":"project","version":2},"tables":{"projects":{}}}', 'project-version'],
  ['{"unit":{"name":"project","version":1},"tables":{"projects":{"owner":{"sessionId":"s","createdAt":0,"runs":"PRIVATE"}}}}', 'project-damaged'],
])('reports malformed or incompatible project history (%s) without partial counts', async (raw, expected) => {
  const { home, report, unit, run } = await fixture()
  await writeFile(join(home, unit), raw)
  await expect(run('diagnose', report)).resolves.toMatchObject({ status: expected, files: 0, sessions: 0, bytes: 0 })
  const summary = await readFile(report, 'utf8')
  expect(summary).not.toContain('PRIVATE')
  expect(summary).not.toContain(home)
  expect(summary).not.toContain('projectHistory')
  expect(await readFile(join(home, unit), 'utf8')).toBe(raw)
})

it('reports absent project history separately and refuses ambiguous layouts without changing the backup', async () => {
  const { home, unit, report, run, project } = await fixture()
  await rename(join(home, unit), join(home, 'isolated-unit'))
  await run('diagnose', report)
  expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({
    status: 'ready', projectHistory: { coverage: 'no-project-data', projects: 0, signals: [] },
  })
  await writeFile(join(home, unit), project)
  await mkdir(join(home, 'storages/project/projects'), { recursive: true })
  await writeFile(join(home, 'storages/project/projects/double.json'), JSON.stringify({ version: 1, record: { sessionId: 'one', createdAt: 0, tasks: [] } }))
  const before = await run('inspect')
  await expect(run('diagnose', report + '.conflict')).resolves.toMatchObject({ status: 'unsupported', files: 0 })
  expect(await run('inspect')).toEqual(before)
})

it.each([
  { audit: [{}] },
  { audit: [{ action: 'model/request', model: { kind: 'request', outcome: 'invalid' } }] },
  { operations: [{ state: 'unknown' }] },
  { operations: [{ tool: 'write', state: 'future-state' }] },
  { runs: [{ status: 'future-state' }] },
])('discards preceding counts when a diagnostic field cannot be read in %o', async (row) => {
  const { home, report, unit, run } = await fixture()
  const ok = { sessionId: 'PRIVATE', createdAt: 0, runs: [{ status: 'limit_stopped' }] }
  await writeFile(join(home, unit), JSON.stringify({ unit: { name: 'project', version: 1 },
    tables: { projects: { ok, invalid: { ...ok, ...row } } } }))
  expect(await run('diagnose', report)).toMatchObject({ files: 0, status: 'project-damaged' })
  const summary = await readFile(report, 'utf8')
  expect(summary).not.toContain('PRIVATE')
  expect(summary).not.toContain('projectHistory')
  expect(summary).toContain('project data')
})

it.each(['unknown.json', 'unexpected/example.json', 'projects/invalid key.json'])(
  'reports an unsupported project path without inferring an empty project history for %s', async (suffix) => {
    const { home, report, run, unit } = await fixture()
    await rename(join(home, unit), join(home, 'isolated-unit'))
    await mkdir(join(home, 'storages/project/projects'), { recursive: true })
    await mkdir(join(home, 'storages/project/unexpected'))
    await writeFile(join(home, 'storages/project', suffix), '{}')
    const before = await run('inspect')
    expect(await run('diagnose', report)).toMatchObject({ status: 'unsupported', files: 0 })
    expect(await readFile(report, 'utf8')).not.toContain('projectHistory')
    expect(await run('inspect')).toEqual(before)
  },
)

it('keeps incomplete or contradictory test receipts visible even when the exit code is zero', async () => {
  const { home, report, run, unit } = await fixture()
  const saved = { status: 'passed', exitCode: 0, timedOut: false, aborted: false, mode: 'read-only', enforcement: 'full',
    command: 'fixed-test', stdout: '', stderr: '', durationMs: 4 }
  const audit = [saved, { ...saved, timedOut: true }, { ...saved, aborted: true }, { ...saved, enforcement: 'partial' },
    { ...saved, command: '' }, { ...saved, durationMs: -1 }, { status: 'passed', exitCode: 0 }].map(reason => ({ action: 'worker.test', reason: JSON.stringify(reason) }))
  const item = { sessionId: 'one', createdAt: 0, audit }
  await writeFile(join(home, unit), JSON.stringify({ unit: { name: 'project', version: 1 }, tables: { projects: { id: item } } }))
  expect(await run('diagnose', report)).toMatchObject({ status: 'ready' })
  expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({
    projectHistory: { signals: [{ code: 'test-unknown', count: 6 }] },
  })
})

it('bounds document buffering without restricting a byte-for-byte backup', async () => {
  const { home, report, unit, run, project, snapshot } = await fixture()
  const limit = 16 * 1024 * 1024
  await writeFile(join(home, unit), project.padEnd(limit))
  expect(await run('diagnose', report)).toMatchObject({ status: 'ready' })
  await writeFile(join(home, unit), project.padEnd(limit + 1))
  const before = await run('inspect')
  expect(await run('diagnose', report + '.large')).toMatchObject({ files: 0, status: 'project-too-large' })
  expect(await readFile(report + '.large', 'utf8')).toContain('16 MiB')
  expect(await run('backup', snapshot)).toEqual(before)
  expect(await run('verify', snapshot)).toEqual(before)
  expect(await run('inspect')).toEqual(before)
})

it('keeps active homes closed and handles a stale holder without removing it', async () => {
  const { home, report, run } = await fixture()
  const name = '.pcs-active-2147483647-stale'
  await mkdir(join(home, name))
  const before = await readdir(home)
  expect(await run('diagnose', report)).toMatchObject({ status: 'ready', sessions: 1 })
  expect(await readdir(home)).toEqual(before)
  const close = await openStandaloneHome(home)
  try {
    const active = await readdir(home)
    expect(await run('diagnose', report + '.active')).toMatchObject({ status: 'busy', files: 0 })
    expect(await readdir(home)).toEqual(active)
  } finally {
    close()
  }
  expect(await readdir(home)).toEqual(before)
})

it('keeps paths, prompts, titles, file names and settings out of diagnostics', async () => {
  const { home, report, run } = await fixture()
  await run('diagnose', report)
  const summary = await readFile(report, 'utf8')
  expect(JSON.parse(summary)).toMatchObject({ release: '1.0.0', files: 2, sessions: 1, status: 'ready' })
  for (const raw of [home, 'Private test title', 'session-one', 'NOT PROJECT DATA', 'credentials', '.env', 'project.json']) {
    expect(summary).not.toContain(raw)
  }
  await expect(run('diagnose', report)).rejects.toMatchObject({ code: 'destination-exists' })
  await expect(run('delete', home)).rejects.toMatchObject({ code: 'usage' })
  await expect(run('backup')).rejects.toMatchObject({ code: 'usage' })
})

async function attachedFile(home: string) {
  const body = 'First batch, 76 finished.'
  const digest = createHash('sha256').update(body).digest('hex')
  const directory = 'attachments/v1/'
  const group = digest.slice(0, 2)
  const object = directory + 'file-objects/' + group + '/' + digest
  const alias = directory + 'files/' + group + '/' + digest + '/results.txt'
  await mkdir(join(home, directory, 'file-objects', group), { recursive: true })
  await mkdir(join(home, directory, 'files', group, digest), { recursive: true })
  await writeFile(join(home, object), body)
  await link(join(home, object), join(home, alias))
  return { alias, object, body }
}

it('preserves the content-addressed file and its in-home display name across an independent restore', async () => {
  const { run, home, restored, snapshot } = await fixture()
  const { alias, object, body } = await attachedFile(home)
  await expect(run('backup', snapshot)).resolves.toMatchObject({ files: 4 })
  await expect(run('restore', snapshot, restored)).resolves.toMatchObject({ files: 4 })
  expect(await readFile(join(restored, alias), 'utf8')).toBe(body)
  expect(await readFile(join(restored, object), 'utf8')).toBe(body)
  await writeFile(join(restored, alias), 'different')
  expect(await readFile(join(home, alias), 'utf8')).toBe(body)
  await expect(runLocalData(['inspect'], restored, '1.0.0')).rejects.toMatchObject({ code: 'damaged' })
})

it('refuses external attachment aliases and unregistered content under the versioned root', async () => {
  const { run, home, restored, snapshot } = await fixture()
  const { object } = await attachedFile(home)
  await link(join(home, object), restored)
  await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'unsupported' })
  expect(existsSync(snapshot)).toBe(false)
  const other = await fixture()
  await mkdir(join(other.home, 'attachments/v1'), { recursive: true })
  await writeFile(join(other.home, 'attachments/v1/extra.txt'), 'unregistered')
  await expect(other.run('backup', other.snapshot)).rejects.toMatchObject({ code: 'unsupported' })
  expect(existsSync(other.snapshot)).toBe(false)
})

it('rejects an additional snapshot root file and leaves the destination absent', async () => {
  const { run, snapshot, restored } = await fixture()
  await run('backup', snapshot)
  await writeFile(join(snapshot, 'notes.txt'), 'extra')
  await expect(run('verify', snapshot)).rejects.toMatchObject({ code: 'damaged' })
  await expect(run('restore', snapshot, restored)).rejects.toMatchObject({ code: 'damaged' })
  expect(existsSync(restored)).toBe(false)
})

it('prevents inspection and backup while a standalone Host owns the home', async () => {
  const { run, home, snapshot, report } = await fixture()
  await writeFile(join(home, '.pcs-active-' + String(process.pid) + '-test'), '')
  await expect(run('inspect')).rejects.toMatchObject({ code: 'busy' })
  await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'busy' })
  await expect(run('diagnose', report)).resolves.toMatchObject({ status: 'busy', files: 0 })
  expect(existsSync(snapshot)).toBe(false)
})

it('keeps backup closed until all profiles release and never starts inside a maintenance window', async () => {
  const { home, run, snapshot } = await fixture()
  const before = await readdir(home)
  const releaseOne = await openStandaloneHome(home)
  const releaseTwo = await openStandaloneHome(home)
  try {
    await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'busy' })
    releaseOne()
    await expect(run('backup', snapshot)).rejects.toMatchObject({ code: 'busy' })
    expect(existsSync(snapshot)).toBe(false)
  } finally {
    releaseTwo()
    releaseOne()
  }
  expect(await readdir(home)).toEqual(before)
  await withFileLock(join(home, '.pcs-maintenance'), async () => {
    await expect(openStandaloneHome(home)).rejects.toMatchObject({ code: 'busy' })
  })
  await expect(run('backup', snapshot)).resolves.toMatchObject({ files: 2 })
  await writeFile(join(home, '.pcs-restore-pending'), 'interrupted')
  await expect(openStandaloneHome(home)).rejects.toMatchObject({ code: 'interrupted' })
})

it('checks the shipped sample by row and digest and rejects bad counts without executing project code', async () => {
  const { run, restored, home } = await fixture()
  await expect(run('example', join(home, 'nested'))).rejects.toMatchObject({ code: 'overlap' })
  await expect(run('example', restored)).resolves.toMatchObject({ status: 'ready', files: 3 })
  expect((await readdir(restored)).sort()).toEqual(['brief.md', 'counts.csv', 'queue.csv'])
  await expect(run('example', restored)).rejects.toMatchObject({ code: 'destination-exists' })
  const queue = join(restored, 'queue.csv')
  const counts = join(restored, 'counts.csv')
  const sha = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')
  await expect(run('check-example', restored)).resolves.toMatchObject({
    status: 'ready', files: 2, totals: { received: 120, completed: 114, waiting: 6, excluded: 0 }, completionRatio: 0.95,
    sources: [{ file: 'counts.csv', sha256: await sha(counts) }, { file: 'queue.csv', sha256: await sha(queue) }],
    reconciliation: [{ batch: 'A', countsLine: 2, queueLine: 2, difference: 0 }, { batch: 'B', countsLine: 3, queueLine: 3, difference: 0 }],
  })
  await writeFile(queue, 'batch,waiting,excluded\nB,3,0\nA,4,0\n')
  await expect(run('check-example', restored)).resolves.toMatchObject({
    status: 'example-mismatch', reconciliation: [{ batch: 'A', queueLine: 3, difference: 0 }, { batch: 'B', queueLine: 2, difference: 1 }],
  })
  await writeFile(queue, 'batch,waiting,excluded\nA,0,0\nB,0,0\n')
  await writeFile(counts, 'batch,received,completed\nA,0,0\nB,0,0\n')
  await expect(run('check-example', restored)).resolves.toMatchObject({ status: 'ready', completionRatio: null })
  await writeFile(queue, 'batch,waiting,excluded\nA,4,0\nB,=0,0\n')
  await expect(run('check-example', restored)).rejects.toMatchObject({ code: 'example-invalid' })
  await expect(run('check-install')).rejects.toMatchObject({ code: 'installation' })
})

it('uses the exact shadow download for a new evaluation sheet, with no data home access or automatic change', async () => {
  const { run, home, snapshot, restored, report } = await fixture()
  const input = JSON.stringify({
    version: 1, policy: '1'.repeat(64), timeZone: 'Asia/Shanghai', current: 0.15,
    observedDays: 1, observations: 1, compared: 1,
    days: Array.from({ length: 7 }, (_, index) => {
      const n = Number(index === 6)
      return { date: '2025-10-0' + String(index + 1), observations: n, compared: n, withCandidates: n, facts: n, bytes: n * 32 }
    }),
    variants: [0.06, 0.15, 0.35].map(threshold => ({ threshold, withCandidates: 1, facts: 1, bytes: 32 })),
  }) + '\n'
  const files = await readdir(home, { recursive: true })
  await writeFile(report, input)
  const summary = await run('shadow-summary', report)
  expect(summary).toMatchObject({ status: 'ready', sessions: 0, shadow: { observedDays: 1, compared: 1, automaticInjection: false } })
  expect(JSON.stringify(summary)).not.toContain(report)
  await run('shadow-template', report, snapshot)
  await expect(run('shadow-template', report, snapshot)).rejects.toMatchObject({ code: 'destination-exists' })
  await expect(run('shadow-template', report, join(home, 'data.json'))).rejects.toMatchObject({ code: 'overlap' })
  const raw = await readFile(snapshot, 'utf8')
  const digest = createHash('sha256').update(input).digest('hex')
  expect(JSON.parse(raw)).toMatchObject({ version: 1, reportSha256: digest, realUseConfirmed: false, lambda: null, mu: null })
  await expect(run('shadow-compare', report, snapshot)).rejects.toMatchObject({ code: 'shadow-invalid' })
  await writeFile(restored, JSON.stringify({ version: 1, reportSha256: digest, evaluationSha256: '2'.repeat(64),
    realUseConfirmed: false, lambda: 0.001, mu: 0.1,
    variants: [0.06, 0.15, 0.35].map(threshold => ({ threshold, trials: 2, passed: 1, injectedTokens: 200,
      evaluatedFacts: 4, staleFacts: 0, evaluatedPairs: 2, conflicts: 0 })),
  }))
  const result = await run('shadow-compare', report, restored)
  expect(result).toMatchObject({ status: 'shadow-incomplete', shadow: {
    state: 'insufficient-evidence', gaps: ['real-use', 'calendar'], configurationChanged: false,
  } })
  expect(result.shadow).not.toHaveProperty('candidates')
  expect(await readFile(report, 'utf8')).toBe(input)
  expect(await readFile(snapshot, 'utf8')).toBe(raw)
  expect(await readdir(home, { recursive: true })).toEqual(files)
})

it('blocks private input, oversized reports, links and an incomplete command without echoing their contents', async () => {
  const { run, home, snapshot, report } = await fixture()
  await expect(run('shadow-compare', report)).rejects.toMatchObject({ code: 'usage' })
  await expect(run('shadow-summary', report, 'ignored')).rejects.toMatchObject({ code: 'usage' })
  await expect(run('shadow-summary', join(home, '.env'))).rejects.toMatchObject({ code: 'overlap' })
  await writeFile(report, '{"query":"unexpected private text"}')
  await expect(run('shadow-summary', report)).rejects.toMatchObject({ code: 'shadow-invalid' })
  await expect(run('shadow-summary', report)).rejects.not.toThrow('unexpected private text')
  await writeFile(report, Buffer.from([0xff, 0x7b, 0x7d]))
  await expect(run('shadow-summary', report)).rejects.toMatchObject({ code: 'shadow-invalid' })
  await writeFile(report, 'x'.repeat(65537))
  await expect(run('shadow-summary', report)).rejects.toMatchObject({ code: 'unsupported' })
  await writeFile(report, '{}')
  await link(report, snapshot)
  await expect(run('shadow-summary', snapshot)).rejects.toMatchObject({ code: 'unsupported' })
})

async function closedWebSnapshot(mode?: 'missing' | 'different') {
  const local = await fixture()
  const { home } = local
  const id = 'session-one'
  const cwd = mode === 'missing' ? undefined : '/example'
  const group = cwd ? '--example--' : '_no-cwd'
  const header = JSON.stringify({ type: 'session', version: 4, id, cwd, createdAt: 1000, isSeeded: false, delegationDepth: 0 }) + '\n'
  await rename(join(home, 'sessions/group'), join(home, 'sessions', group))
  const log = join(home, 'sessions', group, id, 'session.v4.jsonl')
  await writeFile(log, header)
  await writeFile(join(home, 'storages/workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 }, global: { initialized: true, workspaceIds: ['example'] },
    tables: { workspaces: { example: {
      path: mode === 'different' ? '/another' : '/example', title: 'Hidden workspace', sessionIds: [id], createdAt: 'a', updatedAt: 'b',
    } } },
  }))
  return { ...local, log, header }
}

it.each(['single', 'per-record'])('keeps private side snapshots out of diagnostics and restores their exact bytes (%s)', async (layout) => {
  const { home, snapshot, unit, restored, report, run } = await closedWebSnapshot()
  const id = 'df3d89c9-9509-422d-a0ec-128abc0dadce'
  const data = { running: false, objective: 'Private question', criteria: [], constraints: [], decisions: [], recent: [], artifacts: [] }
  const version = 's0-' + createHash('sha256').update(JSON.stringify([id, data])).digest('hex').slice(0, 12)
  const side = { workspaceId: 'example', sessionId: 'session-one', threads: [{
    id, title: 'Private question', version, createdAt: 2, baseEventSeq: 0, snapshot: data, state: 'idle',
    seen: 0, messages: [], audit: [{ action: 'created', seq: 0, at: 2 }],
  }] }
  const file = layout === 'single' ? unit : 'storages/project/side/example.json'
  const record = { sessionId: 'session-one', createdAt: 0 }
  if (layout === 'per-record') {
    await rename(join(home, unit), join(home, '..', 'prior'))
    for (const name of ['projects', 'side']) await mkdir(join(home, 'storages/project', name), { recursive: true })
    await writeFile(join(home, 'storages/project/projects/example.json'), JSON.stringify({ version: 1, record }))
  }
  const raw = JSON.stringify(layout === 'single' ? {
    unit: { name: 'project', version: 1 }, tables: { projects: { example: record }, side: { example: side } },
  } : { version: 1, record: side })
  await writeFile(join(home, file), raw)
  await run('diagnose', report)
  expect(await readFile(report, 'utf8')).not.toMatch(/Private|session-one|df3d89c9/u)
  await run('backup', snapshot)
  await expect(run('preflight', snapshot, '--session-compression', 'none')).resolves.toMatchObject({
    status: 'ready', storage: { projects: 1 }, projectRecords: 1,
  })
  await run('restore', snapshot, restored)
  expect(await readFile(join(restored, file), 'utf8')).toEqual(raw)
  for (const [kind, bad] of [
    ['owner', raw.replace('"workspaceId":"example"', '"workspaceId":"elsewhere"')],
    ['session', raw.replace('"sessionId":"session-one","threads"', '"sessionId":"another","threads"')],
    ['digest', raw.replace(version, 's0-000000000000')],
  ] as const) {
    expect(bad).not.toBe(raw)
    await writeFile(join(home, file), bad)
    await run('backup', snapshot + kind)
    await expect(run('preflight', snapshot + kind, '--session-compression', 'none')).rejects.toMatchObject({ code: 'storage-incompatible' })
  }
})

it('requires an explicit matching target for uncompressed Session storage before Web startup', async () => {
  const { run, snapshot, home } = await closedWebSnapshot()
  const original = await run('backup', snapshot)
  const files = await readdir(snapshot, { recursive: true })
  const result = await run('preflight', snapshot)
  expect(result).toMatchObject({
    status: 'session-encoding', generations: { current: 1, compression: 'none' }, targetCompression: 'zstd',
  })
  expect(result.action).toContain('--session-compression none')
  expect(JSON.stringify(result)).not.toContain(home)
  await expect(run('preflight', snapshot, '--session-compression', 'none')).resolves.toMatchObject({
    status: 'ready', digest: original.digest, generations: { compression: 'none' }, targetCompression: 'none',
  })
  await expect(run('preflight', snapshot, '--session-compression', 'zstd')).resolves.toMatchObject({ status: 'session-encoding' })
  for (const args of [['--session-compression'], ['--session-compression', 'auto'], ['--patch', 'local.yml']]) {
    await expect(run('preflight', snapshot, ...args)).rejects.toMatchObject({ code: 'usage' })
  }
  expect(await readdir(snapshot, { recursive: true })).toEqual(files)
  await expect(run('verify', snapshot)).resolves.toEqual(original)
})

it('checks a compressed Session against the Web default and refuses an uncompressed target', async () => {
  const { log, header, run, snapshot } = await closedWebSnapshot()
  await rename(log, log + '.zstd')
  await writeFile(log + '.zstd', zstdCompressSync(Buffer.from(header)))
  const original = await run('backup', snapshot)
  await expect(run('preflight', snapshot)).resolves.toMatchObject({
    status: 'ready', generations: { compression: 'zstd', current: 1 }, targetCompression: 'zstd',
  })
  const result = await run('preflight', snapshot, '--session-compression', 'none')
  expect(result).toMatchObject({ status: 'session-encoding', targetCompression: 'none' })
  expect(result.action).toContain('zstd')
  await expect(run('verify', snapshot)).resolves.toEqual(original)
})

it.each(['missing', 'different'] as const)('rejects a project primary with a %s Session directory before upgrade', async (mode) => {
  const { log, header, run, snapshot } = await closedWebSnapshot(mode)
  await rename(log, log + '.zstd')
  await writeFile(log + '.zstd', zstdCompressSync(Buffer.from(header)))
  const original = await run('backup', snapshot)
  const files = await readdir(snapshot, { recursive: true })
  await expect(run('preflight', snapshot)).rejects.toMatchObject({ code: 'source-mismatch' })
  expect(await readdir(snapshot, { recursive: true })).toEqual(files)
  await expect(run('verify', snapshot)).resolves.toEqual(original)
})

it('rejects a child Session as the primary even in the registered workspace', async () => {
  const { log, header, run, snapshot } = await closedWebSnapshot()
  const child = header.replace('"delegationDepth":0', '"delegationDepth":1,"origin":"subagent","parentSession":"parent"')
  await writeFile(log, child)
  const original = await run('backup', snapshot)
  await expect(run('preflight', snapshot, '--session-compression', 'none')).rejects.toMatchObject({ code: 'source-mismatch' })
  await expect(run('verify', snapshot)).resolves.toEqual(original)
})

it('keeps a blank project readable without inventing a Session compression mode', async () => {
  const { home, run, snapshot } = await closedWebSnapshot()
  await rename(join(home, 'sessions'), join(home, '..', 'unstarted'))
  const original = await run('backup', snapshot)
  for (const target of ['zstd', 'none']) {
    const result = await run('preflight', snapshot, '--session-compression', target)
    expect(result).toMatchObject({ status: 'ready', targetCompression: target, sessions: 0, storage: { projects: 1 } })
    expect(result.generations).not.toHaveProperty('compression')
  }
  await expect(run('verify', snapshot)).resolves.toEqual(original)
})

it('keeps mixed Session encodings blocked even with an explicit target', async () => {
  const { log, header, run, snapshot } = await closedWebSnapshot()
  await writeFile(log.replace('v4.', 'v3.') + '.zstd', zstdCompressSync(Buffer.from(header.replace('"version":4', '"version":3'))))
  const original = await run('backup', snapshot)
  await expect(run('preflight', snapshot, '--session-compression', 'none')).rejects.toMatchObject({ code: 'session-layout' })
  await expect(run('verify', snapshot)).resolves.toEqual(original)
})

it('previews a supported predecessor through the installed decoder without publishing a new generation', async () => {
  const { log, header, run, snapshot } = await closedWebSnapshot()
  const previous = log.replace('v4.', 'v3.')
  await rename(log, previous)
  await writeFile(previous, header.replace('"version":4', '"version":3'))
  await run('backup', snapshot)
  await run('verify', snapshot)
  const data = join(snapshot, 'data')
  const inputs = await Promise.all(['storages/project.json', 'storages/workspace.json'].map(async (file) => {
    const bytes = await readFile(join(data, file))
    return { file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }))
  const storage = await prepareWebStoragePreview(data, inputs, 16 * 1024 * 1024)
  const dir = join(data, 'sessions')
  const before = await readdir(dir, { recursive: true })
  const summary = await previewSessionUpgrade(dir, ['--example--/session-one/session.v3.jsonl'], undefined, storage.inspect)
  expect(summary).toMatchObject({ current: 0, migrate: 1, unsupported: 0, unreadable: 0 })
  expect(storage.finish()).toMatchObject({ projects: 1, workspaces: 1 })
  await expect(run('preflight', snapshot, '--session-compression', 'none')).resolves.toMatchObject({ status: 'ready', generations: summary })
  expect(await readdir(dir, { recursive: true })).toEqual(before)
})

it('previews the latest Session in a verified snapshot without writing generations or exposing owner data', async () => {
  const { log, run, snapshot, home } = await closedWebSnapshot()
  await writeFile(log.replace('v4.', 'v3.'), 'historical source retained')
  const backup = await run('backup', snapshot)
  const original = await readdir(snapshot, { recursive: true })
  const preview = await run('preflight', snapshot, '--session-compression', 'none')
  expect(preview).toMatchObject({
    status: 'ready', files: 4, sessions: 1, projectRecords: 1, digest: backup.digest,
    generations: { current: 1, migrate: 0, unsupported: 0, unreadable: 0, predecessors: 1 },
    storage: { workspaces: 1, projects: 1, facts: 0, excerpts: 0, imported: 0 },
  })
  expect(JSON.stringify(preview)).not.toMatch(/Hidden|Private|session-one/u)
  expect(JSON.stringify(preview)).not.toContain(home)
  expect(await readdir(snapshot, { recursive: true })).toEqual(original)
  await expect(run('verify', snapshot)).resolves.toMatchObject({ digest: backup.digest })
})

it.each(['future', 'truncated', 'other-session'] as const)('blocks a %s newest Session and never falls back', async (kind) => {
  const { log, header, run, snapshot } = await closedWebSnapshot()
  if (kind === 'future') await writeFile(log.replace('v4.', 'v999.'), header.replace('"version":4', '"version":999'))
  else await writeFile(log, kind === 'truncated' ? header + '{"seq":' : header.replace('session-one', 'another'))
  const backup = await run('backup', snapshot)
  const result = await run('preflight', snapshot)
  expect(result).toMatchObject({
    status: 'session-incompatible', generations: { current: 0, migrate: 0,
      unsupported: kind === 'future' ? 1 : 0, unreadable: kind === 'future' ? 0 : 1 },
  })
  await expect(run('verify', snapshot)).resolves.toMatchObject({ digest: backup.digest })
})

it.each(['current', 'historical', 'orphan', 'cross-project', 'extra-table', 'extra-field', 'pending-forgotten'] as const)(
  'checks %s memory extensions in a closed backup and preserves its bytes', async (kind) => {
    const { home, snapshot, restored, run } = await closedWebSnapshot()
    const file = 'storages/memory.sqlite'
    const db = new DatabaseSync(join(home, file))
    const id = 'e96c99c9-01d7-4226-a53f-91520d4af4a0'
    const fact = 'f6d83593-e55d-4436-8002-4373803064b4'
    const suggestion = 'a88cabb3-1e1a-4076-9b1e-4fb3610c2d59'
    try {
      db.exec(`PRAGMA user_version = 1;
        CREATE TABLE units(name TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT;
        CREATE TABLE unit_globals(unit TEXT PRIMARY KEY REFERENCES units(name), value TEXT NOT NULL) STRICT;
        INSERT INTO units VALUES ('memory', 1)`)
      for (const table of ['facts', 'observations', 'suggestions', 'shares', 'reviews', 'comparisons']) {
        if (kind === 'historical' && table === 'comparisons') continue
        db.exec('CREATE TABLE u_memory_' + table + '(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT')
      }
      if (kind === 'extra-table') db.exec('CREATE TABLE sqliteXunknown (value TEXT) STRICT')
      const project = 'example'
      db.prepare('INSERT INTO u_memory_facts VALUES (?, ?)').run(fact, JSON.stringify({
        state: 'forgotten', id: fact, project, at: 4,
      }))
      db.prepare('INSERT INTO u_memory_suggestions VALUES (?, ?)').run(suggestion, JSON.stringify({
        id: suggestion, project, kind: 'archive', reason: 'expired', fact, at: 2,
        run: '136a23d9-4c15-4655-ad1c-9f51c7316541',
        ...kind === 'pending-forgotten' ? { status: 'pending' } : { status: 'applied', appliedAt: 3 },
      }))
      if (kind !== 'orphan') db.prepare('INSERT INTO u_memory_observations VALUES (?, ?)').run(id, JSON.stringify({
        id, project, session: 'session-one', at: 1, window: 8192, facts: [fact], bytes: 123,
        ...kind === 'extra-field' ? { query: 'Private query' } : {},
      }))
      if (kind !== 'historical') db.prepare('INSERT INTO u_memory_comparisons VALUES (?, ?)').run(id, JSON.stringify({
        id, project: kind === 'cross-project' ? 'different' : project, policy: 'b'.repeat(64),
        selections: [{ threshold: 0.15, count: 1, bytes: 123 }],
      }))
    } finally {
      db.close()
    }
    const backup = await run('backup', snapshot)
    const preview = run('preflight', snapshot, '--session-compression', 'none')
    if (kind === 'historical' || kind === 'current') {
      const result = await preview
      expect(result).toMatchObject({ status: 'ready', memoryFile: true, storage: { facts: 0, forgotten: 1 } })
      expect(JSON.stringify(result)).not.toMatch(/session-one|Private|e96c99c9|f6d83593/u)
      await run('restore', snapshot, restored)
      expect(await readFile(join(restored, file))).toEqual(await readFile(join(home, file)))
    } else {
      await expect(preview).rejects.toMatchObject({ code: 'storage-incompatible' })
      expect(existsSync(restored)).toBe(false)
    }
    await expect(run('verify', snapshot)).resolves.toMatchObject({ digest: backup.digest })
  },
)

it.each(['unavailable-source', 'wrong-owner', 'future-memory', 'forgotten'] as const)(
  'checks SQLite ownership and references for %s without exposing an excerpt', async (kind) => {
    const { home, snapshot, run } = await closedWebSnapshot()
    const path = join(home, 'storages', 'memory.sqlite')
    const db = new DatabaseSync(path)
    const key = 'bc80a737-04ed-4195-87f1-9168a6dffb19'
    try {
      db.exec('PRAGMA journal_mode = WAL; PRAGMA user_version = 1')
      db.exec('CREATE TABLE units(name TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT')
      db.exec('CREATE TABLE unit_globals(unit TEXT PRIMARY KEY REFERENCES units(name), value TEXT NOT NULL) STRICT')
      db.exec('CREATE TABLE u_memory_facts(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT')
      db.prepare('INSERT INTO units VALUES (?, ?)').run('memory', kind === 'future-memory' ? 2 : 1)
      const common = { id: key, project: 'example', at: 0 }
      const row = kind === 'forgotten' ? { ...common, state: 'forgotten' } : {
        ...common, state: 'active', summary: 'Private source excerpt', kind: 'fact', source: 'user_explicit', pinned: false,
        evidence: { evidence_id: 'cc58a841-cfc7-4095-92d2-240b7f1e023d', seq: 1, quote: 'Private source excerpt',
          session: kind === 'wrong-owner' ? 'another' : 'session-one' },
      }
      db.prepare('INSERT INTO u_memory_facts VALUES (?, ?)').run(key, JSON.stringify(row))
    } finally {
      db.close()
    }
    const backup = await run('backup', snapshot)
    const original = await readdir(snapshot, { recursive: true })
    if (kind === 'forgotten') {
      const result = await run('preflight', snapshot, '--session-compression', 'none')
      expect(result).toMatchObject({ status: 'ready', memoryFile: true, storage: { facts: 0, excerpts: 0, forgotten: 1 } })
      expect(JSON.stringify(result)).not.toContain(key)
    } else {
      await expect(run('preflight', snapshot)).rejects.toMatchObject({
        code: kind === 'unavailable-source' ? 'source-mismatch' : 'storage-incompatible',
      })
    }
    expect(await readdir(snapshot, { recursive: true })).toEqual(original)
    await expect(run('verify', snapshot)).resolves.toMatchObject({ digest: backup.digest })
  },
)
